/*
 * ipod-helper: reads and writes a classic iPod's database through libgpod.
 *
 *   ipod-helper info  <mountpoint>
 *   ipod-helper list  <mountpoint>
 *   ipod-helper apply <mountpoint> <plan.json>
 *   ipod-helper flush <mountpoint>
 *
 * Each command prints one JSON object on stdout and exits 0, or prints
 * {"error": "..."} and exits 1. `apply` also writes progress to stderr, one
 * JSON object per line: {"stage": "copying", "done": 3, "total": 10,
 * "title": "..."} while it copies, then {"stage": "writing", ...} while it
 * writes the database and waits for the iPod to take everything.
 *
 * `apply` changes the database in memory and writes it once, at the end, so
 * an interrupted run never leaves a half-written database. Tracks are named
 * by their dbid, which stays the same across writes; libgpod renumbers the
 * short track ids every time it writes. It returns only once what it wrote
 * is on the iPod; `flush` does the same for files the app writes itself.
 *
 * Saving the database takes room too: libgpod writes the cover art then, and
 * each database file as a new copy beside the old one. `apply` stops copying
 * while the plan's `reserveBytes` are still free for that. If the save fails
 * anyway, it takes out what it copied and saves again, so no copied file is
 * left on the iPod outside its database.
 */
#define _GNU_SOURCE /* syncfs, on Linux */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <time.h>
#include <unistd.h>

#include <glib.h>
#include <glib/gstdio.h>
#include <gpod/itdb.h>

#include "cJSON.h"

/* --- Output helpers ------------------------------------------------------ */

/*
 * Where the JSON answer goes: the real stdout. main() points stdout itself at
 * stderr, because libgpod prints its own errors there (g_print), and those
 * would break the answer.
 */
static FILE *answer;

static void print_json(cJSON *json)
{
	char *text = cJSON_PrintUnformatted(json);
	fputs(text, answer);
	fputc('\n', answer);
	fflush(answer);
	free(text);
	cJSON_Delete(json);
}

static int fail(const char *message)
{
	cJSON *json = cJSON_CreateObject();
	cJSON_AddStringToObject(json, "error", message);
	print_json(json);
	return 1;
}

static int fail_gerror(const char *what, GError *error)
{
	gchar *message = g_strdup_printf("%s: %s", what, error ? error->message : "unknown error");
	int status = fail(message);
	g_free(message);
	if (error) g_error_free(error);
	return status;
}

static void add_string(cJSON *object, const char *key, const char *value)
{
	if (value && *value) cJSON_AddStringToObject(object, key, value);
	else cJSON_AddNullToObject(object, key);
}

static gchar *dbid_string(guint64 dbid)
{
	return g_strdup_printf("%016" G_GINT64_MODIFIER "x", dbid);
}

/* --- Reading the plan ---------------------------------------------------- */

static const char *get_string(const cJSON *object, const char *key)
{
	const cJSON *item = cJSON_GetObjectItemCaseSensitive(object, key);
	return cJSON_IsString(item) && item->valuestring[0] ? item->valuestring : NULL;
}

static double get_number(const cJSON *object, const char *key, double fallback)
{
	const cJSON *item = cJSON_GetObjectItemCaseSensitive(object, key);
	return cJSON_IsNumber(item) ? item->valuedouble : fallback;
}

static gboolean get_bool(const cJSON *object, const char *key, gboolean fallback)
{
	const cJSON *item = cJSON_GetObjectItemCaseSensitive(object, key);
	if (cJSON_IsBool(item)) return cJSON_IsTrue(item);
	return fallback;
}

static gchar *dup_string(const cJSON *object, const char *key)
{
	const char *value = get_string(object, key);
	return value ? g_strdup(value) : NULL;
}

/* --- Device -------------------------------------------------------------- */

/* Models whose database must be signed, and how. */
typedef enum { SIGN_NONE, SIGN_HASH58, SIGN_HASH72, SIGN_UNSUPPORTED } Signing;

static Signing signing_for(Itdb_IpodGeneration generation)
{
	switch (generation) {
	case ITDB_IPOD_GENERATION_CLASSIC_1:
	case ITDB_IPOD_GENERATION_CLASSIC_2:
	case ITDB_IPOD_GENERATION_CLASSIC_3:
	case ITDB_IPOD_GENERATION_NANO_3:
	case ITDB_IPOD_GENERATION_NANO_4:
		return SIGN_HASH58;
	case ITDB_IPOD_GENERATION_NANO_5:
		return SIGN_HASH72;
	case ITDB_IPOD_GENERATION_NANO_6:
	case ITDB_IPOD_GENERATION_TOUCH_1:
	case ITDB_IPOD_GENERATION_TOUCH_2:
	case ITDB_IPOD_GENERATION_TOUCH_3:
	case ITDB_IPOD_GENERATION_TOUCH_4:
	case ITDB_IPOD_GENERATION_IPHONE_1:
	case ITDB_IPOD_GENERATION_IPHONE_2:
	case ITDB_IPOD_GENERATION_IPHONE_3:
	case ITDB_IPOD_GENERATION_IPHONE_4:
	case ITDB_IPOD_GENERATION_IPAD_1:
	case ITDB_IPOD_GENERATION_MOBILE:
		return SIGN_UNSUPPORTED;
	default:
		return SIGN_NONE;
	}
}

static const char *signing_name(Signing signing)
{
	switch (signing) {
	case SIGN_HASH58: return "hash58";
	case SIGN_HASH72: return "hash72";
	case SIGN_UNSUPPORTED: return "unsupported";
	default: return "none";
	}
}

/*
 * Why this iPod's database can't be written, or NULL when it can. Writing a
 * database for a model we can't identify, or without what its signature
 * needs, leaves an iPod that shows no music.
 */
static gchar *write_blocker(Itdb_Device *device, const gchar *mountpoint)
{
	const Itdb_IpodInfo *info = itdb_device_get_ipod_info(device);
	if (!info || info->ipod_generation == ITDB_IPOD_GENERATION_UNKNOWN)
		return g_strdup("This iPod's model couldn't be identified, so its database isn't written.");

	Signing signing = signing_for(info->ipod_generation);
	if (signing == SIGN_UNSUPPORTED)
		return g_strdup_printf("Writing to an %s isn't supported yet.",
			itdb_info_get_ipod_generation_string(info->ipod_generation));

	if (signing == SIGN_HASH58) {
		gchar *guid = itdb_device_get_sysinfo(device, "FirewireGuid");
		gboolean has_guid = guid && *guid;
		g_free(guid);
		if (!has_guid)
			return g_strdup("The iPod's FireWire ID is missing from its SysInfo file, so its database can't be signed.");
	}

	if (signing == SIGN_HASH72) {
		gchar *hash_info = g_build_filename(mountpoint, "iPod_Control", "Device", "HashInfo", NULL);
		gboolean exists = g_file_test(hash_info, G_FILE_TEST_EXISTS);
		g_free(hash_info);
		if (!exists)
			return g_strdup("This iPod nano needs one sync with Finder or iTunes first, to create the file its database signature needs.");
	}
	return NULL;
}

/*
 * What one cover takes on the iPod: libgpod writes it in each size the model
 * shows, at 16 bits a pixel. The sizes are libgpod 0.8.3's own
 * (itdb_device.c), which it doesn't make public.
 */
static guint64 cover_bytes(Itdb_IpodGeneration generation)
{
	switch (generation) {
	case ITDB_IPOD_GENERATION_PHOTO:
		return 2 * (56 * 56 + 140 * 140);
	case ITDB_IPOD_GENERATION_NANO_1:
	case ITDB_IPOD_GENERATION_NANO_2:
		return 2 * (42 * 42 + 100 * 100);
	case ITDB_IPOD_GENERATION_VIDEO_1:
	case ITDB_IPOD_GENERATION_VIDEO_2:
		return 2 * (100 * 100 + 200 * 200);
	case ITDB_IPOD_GENERATION_NANO_3:
	case ITDB_IPOD_GENERATION_CLASSIC_1:
	case ITDB_IPOD_GENERATION_CLASSIC_2:
	case ITDB_IPOD_GENERATION_CLASSIC_3:
		return 2 * (56 * 56 + 128 * 128 + 128 * 128 + 320 * 320);
	case ITDB_IPOD_GENERATION_NANO_4:
		return 2 * (128 * 128 + 128 * 128 + 240 * 240 + 50 * 50 + 80 * 80 + 240 * 240);
	case ITDB_IPOD_GENERATION_NANO_5:
		return 2 * (128 * 128 + 80 * 80 + 240 * 240 + 50 * 50);
	default:
		return 0;
	}
}

/*
 * Whether the tracks of an album share one cover (libgpod's "sparse
 * artwork"), or each keeps a copy of its own as on older models.
 */
static gboolean shares_covers(Itdb_IpodGeneration generation)
{
	switch (generation) {
	case ITDB_IPOD_GENERATION_NANO_3:
	case ITDB_IPOD_GENERATION_NANO_4:
	case ITDB_IPOD_GENERATION_NANO_5:
	case ITDB_IPOD_GENERATION_CLASSIC_1:
	case ITDB_IPOD_GENERATION_CLASSIC_2:
	case ITDB_IPOD_GENERATION_CLASSIC_3:
		return TRUE;
	default:
		return FALSE;
	}
}

/* The database files a save writes anew, each beside the old one until it replaces it. */
static guint64 database_bytes(const gchar *mountpoint)
{
	gchar *paths[] = {
		itdb_get_itunesdb_path(mountpoint),
		itdb_get_itunescdb_path(mountpoint),
		itdb_get_artworkdb_path(mountpoint),
	};
	guint64 total = 0;
	for (gsize i = 0; i < G_N_ELEMENTS(paths); i++) {
		struct stat st;
		if (paths[i] && g_stat(paths[i], &st) == 0) total += (guint64)st.st_size;
		g_free(paths[i]);
	}
	return total;
}

static Itdb_Device *open_device(const gchar *mountpoint)
{
	Itdb_Device *device = itdb_device_new();
	itdb_device_set_mountpoint(device, mountpoint);
	itdb_device_read_sysinfo(device);
	return device;
}

static int cmd_info(const gchar *mountpoint)
{
	gchar *control = g_build_filename(mountpoint, "iPod_Control", NULL);
	gboolean is_ipod = g_file_test(control, G_FILE_TEST_IS_DIR);
	g_free(control);
	if (!is_ipod) return fail("There's no iPod_Control folder here, so this isn't an iPod in disk mode.");

	Itdb_Device *device = open_device(mountpoint);
	const Itdb_IpodInfo *info = itdb_device_get_ipod_info(device);
	cJSON *json = cJSON_CreateObject();

	if (info && info->ipod_generation != ITDB_IPOD_GENERATION_UNKNOWN) {
		add_string(json, "modelNumber", info->model_number);
		add_string(json, "modelName", itdb_info_get_ipod_model_name_string(info->ipod_model));
		add_string(json, "generation", itdb_info_get_ipod_generation_string(info->ipod_generation));
		cJSON_AddNumberToObject(json, "capacityGB", info->capacity);
		cJSON_AddStringToObject(json, "signing", signing_name(signing_for(info->ipod_generation)));
	} else {
		cJSON_AddNullToObject(json, "modelNumber");
		cJSON_AddNullToObject(json, "modelName");
		cJSON_AddNullToObject(json, "generation");
		cJSON_AddNullToObject(json, "capacityGB");
		cJSON_AddNullToObject(json, "signing");
	}

	gchar *model_string = itdb_device_get_sysinfo(device, "ModelNumStr");
	add_string(json, "sysinfoModel", model_string);
	g_free(model_string);
	gchar *guid = itdb_device_get_sysinfo(device, "FirewireGuid");
	cJSON_AddBoolToObject(json, "hasFirewireId", guid && *guid);
	g_free(guid);

	gboolean artwork = itdb_device_supports_artwork(device);
	cJSON_AddBoolToObject(json, "supportsArtwork", artwork);
	cJSON_AddBoolToObject(json, "supportsPodcasts", itdb_device_supports_podcast(device));
	cJSON_AddBoolToObject(json, "supportsVideo", itdb_device_supports_video(device));

	gchar *blocker = write_blocker(device, mountpoint);
	add_string(json, "writeBlocker", blocker);
	g_free(blocker);

	/* What a sync needs room for besides its files (see the top of this file). */
	Itdb_IpodGeneration generation = info ? info->ipod_generation : ITDB_IPOD_GENERATION_UNKNOWN;
	cJSON_AddNumberToObject(json, "coverBytes", artwork ? (double)cover_bytes(generation) : 0);
	cJSON_AddBoolToObject(json, "sharedCovers", shares_covers(generation));
	cJSON_AddNumberToObject(json, "databaseBytes", (double)database_bytes(mountpoint));

	struct statvfs fs;
	if (statvfs(mountpoint, &fs) == 0) {
		cJSON_AddNumberToObject(json, "totalBytes", (double)fs.f_blocks * fs.f_frsize);
		cJSON_AddNumberToObject(json, "freeBytes", (double)fs.f_bavail * fs.f_frsize);
		/* Every file takes whole blocks. */
		cJSON_AddNumberToObject(json, "blockBytes", (double)fs.f_frsize);
	}

	itdb_device_free(device);
	print_json(json);
	return 0;
}

/* --- Listing ------------------------------------------------------------- */

static const char *media_kind(guint32 mediatype)
{
	if (mediatype & ITDB_MEDIATYPE_AUDIOBOOK) return "audiobook";
	if (mediatype & ITDB_MEDIATYPE_PODCAST) return "podcast";
	if (mediatype & (ITDB_MEDIATYPE_MOVIE | ITDB_MEDIATYPE_MUSICVIDEO | ITDB_MEDIATYPE_TVSHOW)) return "video";
	return "music";
}

static cJSON *track_json(Itdb_Track *track)
{
	cJSON *json = cJSON_CreateObject();
	gchar *dbid = dbid_string(track->dbid);
	cJSON_AddStringToObject(json, "dbid", dbid);
	g_free(dbid);
	add_string(json, "title", track->title);
	add_string(json, "artist", track->artist);
	add_string(json, "album", track->album);
	add_string(json, "albumArtist", track->albumartist);
	add_string(json, "genre", track->genre);
	add_string(json, "composer", track->composer);
	cJSON_AddNumberToObject(json, "trackNumber", track->track_nr);
	cJSON_AddNumberToObject(json, "discNumber", track->cd_nr);
	cJSON_AddNumberToObject(json, "year", track->year);
	cJSON_AddNumberToObject(json, "durationMs", track->tracklen);
	cJSON_AddNumberToObject(json, "size", track->size);
	cJSON_AddNumberToObject(json, "bitrate", track->bitrate);
	cJSON_AddNumberToObject(json, "sampleRate", track->samplerate);
	add_string(json, "filetype", track->filetype);
	cJSON_AddStringToObject(json, "kind", media_kind(track->mediatype));
	cJSON_AddNumberToObject(json, "mediaType", track->mediatype);
	cJSON_AddNumberToObject(json, "playCount", track->playcount);
	cJSON_AddNumberToObject(json, "rating", track->rating);
	cJSON_AddNumberToObject(json, "lastPlayed", (double)track->time_played);
	cJSON_AddNumberToObject(json, "added", (double)track->time_added);
	cJSON_AddNumberToObject(json, "bookmarkMs", track->bookmark_time);
	cJSON_AddBoolToObject(json, "rememberPosition", track->remember_playback_position != 0);
	cJSON_AddBoolToObject(json, "skipShuffle", track->skip_when_shuffling != 0);
	/* iTunes marks a podcast episode unplayed with 2 and played with 1. */
	cJSON_AddNumberToObject(json, "markUnplayed", track->mark_unplayed);
	cJSON_AddBoolToObject(json, "compilation", track->compilation != 0);
	cJSON_AddBoolToObject(json, "hasArtwork", itdb_track_has_thumbnails(track));
	add_string(json, "podcastUrl", track->podcasturl);
	add_string(json, "podcastRss", track->podcastrss);

	gchar *path = itdb_filename_on_ipod(track);
	add_string(json, "path", path);
	g_free(path);

	cJSON *chapters = cJSON_AddArrayToObject(json, "chapters");
	if (track->chapterdata) {
		for (GList *l = track->chapterdata->chapters; l; l = l->next) {
			Itdb_Chapter *chapter = l->data;
			cJSON *c = cJSON_CreateObject();
			cJSON_AddNumberToObject(c, "startMs", chapter->startpos);
			add_string(c, "title", chapter->chaptertitle);
			cJSON_AddItemToArray(chapters, c);
		}
	}
	return json;
}

static int cmd_list(const gchar *mountpoint)
{
	GError *error = NULL;
	Itdb_iTunesDB *db = itdb_parse(mountpoint, &error);
	if (!db) return fail_gerror("Couldn't read the iPod's database", error);

	cJSON *json = cJSON_CreateObject();
	cJSON *tracks = cJSON_AddArrayToObject(json, "tracks");
	for (GList *l = db->tracks; l; l = l->next) cJSON_AddItemToArray(tracks, track_json(l->data));

	cJSON *playlists = cJSON_AddArrayToObject(json, "playlists");
	for (GList *l = db->playlists; l; l = l->next) {
		Itdb_Playlist *playlist = l->data;
		cJSON *p = cJSON_CreateObject();
		add_string(p, "name", playlist->name);
		cJSON_AddBoolToObject(p, "master", itdb_playlist_is_mpl(playlist));
		cJSON_AddBoolToObject(p, "podcasts", itdb_playlist_is_podcasts(playlist));
		cJSON_AddBoolToObject(p, "smart", playlist->is_spl);
		cJSON *members = cJSON_AddArrayToObject(p, "tracks");
		/* The master playlist lists every track; its members would only repeat them. */
		if (!itdb_playlist_is_mpl(playlist)) {
			for (GList *m = playlist->members; m; m = m->next) {
				gchar *dbid = dbid_string(((Itdb_Track *)m->data)->dbid);
				cJSON_AddItemToArray(members, cJSON_CreateString(dbid));
				g_free(dbid);
			}
		}
		cJSON_AddItemToArray(playlists, p);
	}

	itdb_free(db);
	print_json(json);
	return 0;
}

/* --- Flushing ------------------------------------------------------------ */

/*
 * A write returns once the computer has the data, which can be long before a
 * slow iPod has it. Until then a stall or an unplugged cable loses it, however
 * finished the sync looks. These wait for the iPod itself, and return 0 or an
 * errno value.
 */

/* Waits until a file's contents are on the iPod. */
static int flush_file(const gchar *path)
{
	int fd = g_open(path, O_RDONLY, 0);
	if (fd < 0) return errno;
	int status = fsync(fd) == 0 ? 0 : errno;
	close(fd);
	return status;
}

/*
 * Waits until everything written to the iPod's volume is on it, folder
 * changes included, and has the drive write out its own cache too.
 */
static int flush_volume(const gchar *mountpoint)
{
#ifdef __APPLE__
	/* Syncs every file on the volume and waits, then flushes the drive (F_FULLFSYNC). */
	return sync_volume_np(mountpoint, SYNC_VOLUME_FULLSYNC | SYNC_VOLUME_WAIT);
#else
	int fd = open(mountpoint, O_RDONLY | O_DIRECTORY);
	if (fd < 0) return errno;
	/* syncfs writes out the volume; fsync on it then flushes the drive's cache. */
	int status = syncfs(fd) == 0 && fsync(fd) == 0 ? 0 : errno;
	close(fd);
	return status;
#endif
}

static gchar *flush_failure(int status)
{
	return g_strdup_printf("Couldn't finish writing to the iPod: %s", g_strerror(status));
}

static int cmd_flush(const gchar *mountpoint)
{
	int status = flush_volume(mountpoint);
	if (status != 0) {
		gchar *message = flush_failure(status);
		int result = fail(message);
		g_free(message);
		return result;
	}
	cJSON *json = cJSON_CreateObject();
	cJSON_AddBoolToObject(json, "ok", TRUE);
	print_json(json);
	return 0;
}

/* --- Applying a plan ----------------------------------------------------- */

static Itdb_Track *track_by_dbid(Itdb_iTunesDB *db, const char *dbid_text)
{
	if (!dbid_text) return NULL;
	guint64 dbid = g_ascii_strtoull(dbid_text, NULL, 16);
	for (GList *l = db->tracks; l; l = l->next) {
		Itdb_Track *track = l->data;
		if (track->dbid == dbid) return track;
	}
	return NULL;
}

static Itdb_Playlist *ensure_podcasts_playlist(Itdb_iTunesDB *db)
{
	Itdb_Playlist *podcasts = itdb_playlist_podcasts(db);
	if (podcasts) return podcasts;
	podcasts = itdb_playlist_new("Podcasts", FALSE);
	itdb_playlist_set_podcasts(podcasts);
	itdb_playlist_add(db, podcasts, -1);
	return podcasts;
}

/* A plain playlist by name: not the master playlist, the Podcasts one or a smart one. */
static Itdb_Playlist *find_playlist(Itdb_iTunesDB *db, const char *name)
{
	for (GList *l = db->playlists; l; l = l->next) {
		Itdb_Playlist *playlist = l->data;
		if (itdb_playlist_is_mpl(playlist) || itdb_playlist_is_podcasts(playlist) || playlist->is_spl) continue;
		if (playlist->name && strcmp(playlist->name, name) == 0) return playlist;
	}
	return NULL;
}

static Itdb_Playlist *ensure_playlist(Itdb_iTunesDB *db, const char *name)
{
	Itdb_Playlist *playlist = find_playlist(db, name);
	if (playlist) return playlist;
	playlist = itdb_playlist_new(name, FALSE);
	itdb_playlist_add(db, playlist, -1);
	return playlist;
}

/* Takes a track out of every playlist and the database, and frees it. */
static void detach_track(Itdb_iTunesDB *db, Itdb_Track *track)
{
	for (GList *l = db->playlists; l; l = l->next) {
		Itdb_Playlist *playlist = l->data;
		while (itdb_playlist_contains_track(playlist, track)) itdb_playlist_remove_track(playlist, track);
	}
	itdb_track_remove(track);
}

/* True when path lies inside the iPod's music folder: the only place this program deletes files. */
static gboolean inside_music_dir(const gchar *mountpoint, const gchar *path)
{
	gchar *music = itdb_get_music_dir(mountpoint);
	if (!music) return FALSE;
	gchar *prefix = g_str_has_suffix(music, G_DIR_SEPARATOR_S) ? g_strdup(music) : g_strconcat(music, G_DIR_SEPARATOR_S, NULL);
	gboolean inside = g_str_has_prefix(path, prefix) && strstr(path, "..") == NULL;
	g_free(prefix);
	g_free(music);
	return inside;
}

static void progress(const char *stage, int done, int total, const char *title)
{
	cJSON *json = cJSON_CreateObject();
	cJSON_AddStringToObject(json, "stage", stage);
	cJSON_AddNumberToObject(json, "done", done);
	cJSON_AddNumberToObject(json, "total", total);
	add_string(json, "title", title);
	char *text = cJSON_PrintUnformatted(json);
	fprintf(stderr, "%s\n", text);
	fflush(stderr);
	free(text);
	cJSON_Delete(json);
}

static void add_failure(cJSON *failed, const char *key, const cJSON *id, const char *message)
{
	cJSON *f = cJSON_CreateObject();
	cJSON_AddItemToObject(f, key, cJSON_Duplicate(id, 1));
	cJSON_AddStringToObject(f, "error", message);
	cJSON_AddItemToArray(failed, f);
}

static Itdb_Track *new_track(const cJSON *spec)
{
	Itdb_Track *track = itdb_track_new();
	track->title = dup_string(spec, "title");
	track->artist = dup_string(spec, "artist");
	track->album = dup_string(spec, "album");
	track->albumartist = dup_string(spec, "albumArtist");
	track->genre = dup_string(spec, "genre");
	track->composer = dup_string(spec, "composer");
	track->comment = dup_string(spec, "comment");
	track->description = dup_string(spec, "description");
	track->filetype = dup_string(spec, "filetype");
	track->sort_artist = dup_string(spec, "sortArtist");
	track->sort_albumartist = dup_string(spec, "sortAlbumArtist");
	track->sort_album = dup_string(spec, "sortAlbum");
	track->sort_title = dup_string(spec, "sortTitle");
	track->track_nr = (gint32)get_number(spec, "trackNumber", 0);
	track->tracks = (gint32)get_number(spec, "trackCount", 0);
	track->cd_nr = (gint32)get_number(spec, "discNumber", 0);
	track->cds = (gint32)get_number(spec, "discCount", 0);
	track->year = (gint32)get_number(spec, "year", 0);
	track->tracklen = (gint32)get_number(spec, "durationMs", 0);
	track->bitrate = (gint32)get_number(spec, "bitrate", 0);
	track->samplerate = (guint16)get_number(spec, "sampleRate", 44100);
	track->rating = (guint32)get_number(spec, "rating", 0);
	track->bookmark_time = (guint32)get_number(spec, "bookmarkMs", 0);
	track->compilation = get_bool(spec, "compilation", FALSE) ? 1 : 0;
	track->time_added = time(NULL);
	track->time_modified = track->time_added;
	track->time_released = (time_t)get_number(spec, "releasedAt", 0);
	track->visible = 1;

	const char *kind = get_string(spec, "kind");
	if (kind && strcmp(kind, "audiobook") == 0) {
		track->mediatype = ITDB_MEDIATYPE_AUDIOBOOK;
		track->remember_playback_position = 1;
		track->skip_when_shuffling = 1;
	} else if (kind && strcmp(kind, "podcast") == 0) {
		track->mediatype = ITDB_MEDIATYPE_PODCAST;
		track->remember_playback_position = 1;
		track->skip_when_shuffling = 1;
		track->mark_unplayed = get_bool(spec, "played", FALSE) ? 0x01 : 0x02;
		track->podcasturl = dup_string(spec, "podcastUrl");
		track->podcastrss = dup_string(spec, "podcastRss");
		track->category = dup_string(spec, "category");
	} else {
		track->mediatype = ITDB_MEDIATYPE_AUDIO;
	}

	const cJSON *chapters = cJSON_GetObjectItemCaseSensitive(spec, "chapters");
	if (cJSON_IsArray(chapters) && cJSON_GetArraySize(chapters) > 0) {
		Itdb_Chapterdata *data = itdb_chapterdata_new();
		const cJSON *chapter;
		cJSON_ArrayForEach(chapter, chapters) {
			gchar *title = dup_string(chapter, "title");
			itdb_chapterdata_add_chapter(data, (guint32)get_number(chapter, "startMs", 0), title ? title : "");
			g_free(title);
		}
		track->chapterdata = data;
	}
	return track;
}

/*
 * Writes the database once every file it names is on the iPod, and returns
 * once the database is too. On failure, error is a G_FILE_ERROR whose code
 * tells a full iPod (G_FILE_ERROR_NOSPC) from the rest, and written says
 * whether the database was written all the same, and only waiting for the
 * iPod to take it failed.
 */
static gboolean write_database(Itdb_iTunesDB *db, const gchar *mountpoint, gboolean *written, GError **error)
{
	*written = FALSE;
	int status = flush_volume(mountpoint);
	if (status == 0) {
		if (!itdb_write(db, error)) {
			if (!*error) g_set_error_literal(error, G_FILE_ERROR, G_FILE_ERROR_FAILED, "unknown error");
			g_prefix_error(error, "Couldn't save the iPod's database: ");
			return FALSE;
		}
		*written = TRUE;
		status = flush_volume(mountpoint);
	}
	if (status != 0) {
		gchar *message = flush_failure(status);
		g_set_error_literal(error, G_FILE_ERROR, g_file_error_from_errno(status), message);
		g_free(message);
		return FALSE;
	}
	return TRUE;
}

/* The sizes of the cover art files (.ithmb), by path. */
static GHashTable *artwork_sizes(const gchar *mountpoint)
{
	GHashTable *sizes = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
	gchar *dir = itdb_get_artwork_dir(mountpoint);
	GDir *listing = dir ? g_dir_open(dir, 0, NULL) : NULL;
	const gchar *name;
	while (listing && (name = g_dir_read_name(listing))) {
		if (!g_str_has_suffix(name, ".ithmb")) continue;
		gchar *path = g_build_filename(dir, name, NULL);
		struct stat st;
		if (g_stat(path, &st) != 0) {
			g_free(path);
			continue;
		}
		goffset *size = g_new(goffset, 1);
		*size = st.st_size;
		g_hash_table_insert(sizes, path, size);
	}
	if (listing) g_dir_close(listing);
	g_free(dir);
	return sizes;
}

/*
 * Sets the cover art files back to their sizes before a save that failed: it
 * left the covers it was writing in them, the last one cut short. libgpod only
 * tidies a file that holds a whole number of covers, so it would never tidy
 * those files again.
 */
static void restore_artwork(const gchar *mountpoint, GHashTable *before)
{
	GHashTable *now = artwork_sizes(mountpoint);
	GHashTableIter iter;
	gpointer path, size;
	g_hash_table_iter_init(&iter, now);
	while (g_hash_table_iter_next(&iter, &path, &size)) {
		const goffset *was = g_hash_table_lookup(before, path);
		if (!was) g_unlink(path);
		else if (*was != *(goffset *)size && truncate(path, *was) != 0)
			fprintf(stderr, "Couldn't set %s back: %s\n", (const char *)path, g_strerror(errno));
	}
	g_hash_table_destroy(now);
}

/* Whether copying a file this size still leaves `reserve` bytes free on the iPod. */
static gboolean leaves_room(const gchar *mountpoint, goffset size, guint64 reserve)
{
	struct statvfs fs;
	/* Can't tell: the copy finds out. */
	if (statvfs(mountpoint, &fs) != 0 || fs.f_frsize == 0) return TRUE;
	guint64 block = fs.f_frsize;
	guint64 on_disk = ((guint64)size + block - 1) / block * block;
	return (guint64)fs.f_bavail * block >= on_disk + reserve;
}

static int cmd_apply(const gchar *mountpoint, const gchar *plan_path)
{
	gchar *plan_text = NULL;
	GError *error = NULL;
	if (!g_file_get_contents(plan_path, &plan_text, NULL, &error))
		return fail_gerror("Couldn't read the sync plan", error);
	cJSON *plan = cJSON_Parse(plan_text);
	g_free(plan_text);
	if (!plan) return fail("The sync plan isn't valid JSON.");

	Itdb_Device *device = open_device(mountpoint);
	gchar *blocker = write_blocker(device, mountpoint);
	gboolean supports_artwork = itdb_device_supports_artwork(device);
	itdb_device_free(device);
	if (blocker) {
		int status = fail(blocker);
		g_free(blocker);
		cJSON_Delete(plan);
		return status;
	}

	Itdb_iTunesDB *db = itdb_parse(mountpoint, &error);
	if (!db) {
		cJSON_Delete(plan);
		return fail_gerror("Couldn't read the iPod's database", error);
	}

	const cJSON *removals = cJSON_GetObjectItemCaseSensitive(plan, "remove");
	const cJSON *additions = cJSON_GetObjectItemCaseSensitive(plan, "add");
	const cJSON *updates = cJSON_GetObjectItemCaseSensitive(plan, "update");
	int total = cJSON_GetArraySize(removals) + cJSON_GetArraySize(additions) + cJSON_GetArraySize(updates);
	int done = 0;
	/* Room to keep free for saving the database, which comes last. */
	double reserve_bytes = get_number(plan, "reserveBytes", 0);
	guint64 reserve = reserve_bytes > 0 ? (guint64)reserve_bytes : 0;
	/* The iPod ran out of room: what's copied stays, the rest isn't. */
	gboolean full = FALSE;

	cJSON *result = cJSON_CreateObject();
	cJSON *removed = cJSON_AddArrayToObject(result, "removed");
	cJSON *added = cJSON_AddArrayToObject(result, "added");
	cJSON *updated = cJSON_AddArrayToObject(result, "updated");
	cJSON *failed = cJSON_AddArrayToObject(result, "failed");
	/* The tracks copied just now, by their index in "add": NULL where copying failed. */
	int addition_count = cJSON_GetArraySize(additions);
	Itdb_Track **added_tracks = g_new0(Itdb_Track *, addition_count > 0 ? addition_count : 1);

	/* Removals first, so their space is free for what comes in. */
	const cJSON *item;
	cJSON_ArrayForEach(item, removals) {
		Itdb_Track *track = track_by_dbid(db, cJSON_IsString(item) ? item->valuestring : NULL);
		if (!track) {
			add_failure(failed, "dbid", item, "This track isn't on the iPod any more.");
		} else {
			progress("copying", done, total, track->title);
			gchar *file = itdb_filename_on_ipod(track);
			detach_track(db, track);
			if (file && inside_music_dir(mountpoint, file)) g_unlink(file);
			g_free(file);
			cJSON_AddItemToArray(removed, cJSON_Duplicate(item, 1));
		}
		done++;
	}

	cJSON_ArrayForEach(item, updates) {
		Itdb_Track *track = track_by_dbid(db, get_string(item, "dbid"));
		const cJSON *id = cJSON_GetObjectItemCaseSensitive(item, "dbid");
		if (!track) {
			add_failure(failed, "dbid", id, "This track isn't on the iPod any more.");
		} else {
			const cJSON *bookmark = cJSON_GetObjectItemCaseSensitive(item, "bookmarkMs");
			if (cJSON_IsNumber(bookmark)) track->bookmark_time = (guint32)bookmark->valuedouble;
			const cJSON *played = cJSON_GetObjectItemCaseSensitive(item, "played");
			if (cJSON_IsBool(played)) track->mark_unplayed = cJSON_IsTrue(played) ? 0x01 : 0x02;
			cJSON_AddItemToArray(updated, cJSON_Duplicate(id, 1));
		}
		done++;
	}

	int index = 0;
	cJSON_ArrayForEach(item, additions) {
		const char *file = get_string(item, "file");
		const char *title = get_string(item, "title");
		cJSON *index_json = cJSON_CreateNumber(index);
		progress("copying", done, total, title);

		struct stat st;
		if (!file || g_stat(file, &st) != 0) {
			add_failure(failed, "index", index_json, "The file to copy is missing.");
		} else if (!leaves_room(mountpoint, st.st_size, reserve)) {
			full = TRUE;
			cJSON_Delete(index_json);
			break;
		} else {
			Itdb_Track *track = new_track(item);
			track->size = (guint32)st.st_size;
			itdb_track_add(db, track, -1);
			itdb_playlist_add_track(itdb_playlist_mpl(db), track, -1);
			if (track->mediatype == ITDB_MEDIATYPE_PODCAST)
				itdb_playlist_add_track(ensure_podcasts_playlist(db), track, -1);

			const cJSON *playlists = cJSON_GetObjectItemCaseSensitive(item, "playlists");
			const cJSON *name;
			cJSON_ArrayForEach(name, playlists) {
				if (cJSON_IsString(name) && name->valuestring[0])
					itdb_playlist_add_track(ensure_playlist(db, name->valuestring), track, -1);
			}

			const char *artwork = get_string(item, "artwork");
			if (artwork && supports_artwork) itdb_track_set_thumbnails(track, artwork);

			GError *copy_error = NULL;
			gboolean copied = itdb_cp_track_to_ipod(track, file, &copy_error);
			gchar *path = copied ? itdb_filename_on_ipod(track) : NULL;
			/* The next file starts once this one is on the iPod, so progress keeps pace with the iPod. */
			int status = path ? flush_file(path) : 0;
			if (status != 0) {
				copied = FALSE;
				g_set_error(&copy_error, G_FILE_ERROR, g_file_error_from_errno(status),
					"It didn't finish writing to the iPod: %s", g_strerror(status));
			}
			if (copied) {
				added_tracks[index] = track;
			} else {
				/* A full iPod stops the run: everything after this would fail the same way. */
				gboolean no_room = g_error_matches(copy_error, G_FILE_ERROR, G_FILE_ERROR_NOSPC);
				add_failure(failed, "index", index_json, copy_error ? copy_error->message : "Copying failed.");
				if (copy_error) g_error_free(copy_error);
				detach_track(db, track);
				/* A copy the iPod didn't take only uses up space. */
				if (path && inside_music_dir(mountpoint, path)) g_unlink(path);
				if (no_room) {
					g_free(path);
					full = TRUE;
					cJSON_Delete(index_json);
					break;
				}
			}
			g_free(path);
		}
		cJSON_Delete(index_json);
		done++;
		index++;
	}

	/*
	 * Playlists the app keeps: each is set to exactly these tracks, in this
	 * order. A track is named by its dbid when it was on the iPod already, or
	 * by its index in "add" when it was copied just now.
	 */
	const cJSON *playlists = cJSON_GetObjectItemCaseSensitive(plan, "playlists");
	cJSON *playlists_set = cJSON_AddArrayToObject(result, "playlists");
	cJSON_ArrayForEach(item, playlists) {
		const char *name = get_string(item, "name");
		if (!name || !name[0]) continue;
		Itdb_Playlist *playlist = ensure_playlist(db, name);
		while (playlist->members) itdb_playlist_remove_track(playlist, playlist->members->data);
		const cJSON *member;
		cJSON_ArrayForEach(member, cJSON_GetObjectItemCaseSensitive(item, "tracks")) {
			Itdb_Track *track = NULL;
			if (cJSON_IsString(member)) track = track_by_dbid(db, member->valuestring);
			else if (cJSON_IsNumber(member) && member->valueint >= 0 && member->valueint < addition_count) track = added_tracks[member->valueint];
			if (track && !itdb_playlist_contains_track(playlist, track)) itdb_playlist_add_track(playlist, track, -1);
		}
		cJSON_AddItemToArray(playlists_set, cJSON_CreateString(name));
	}

	/* Playlists the app made that it doesn't keep any more. */
	cJSON *playlists_removed = cJSON_AddArrayToObject(result, "removedPlaylists");
	cJSON_ArrayForEach(item, cJSON_GetObjectItemCaseSensitive(plan, "removePlaylists")) {
		Itdb_Playlist *playlist = cJSON_IsString(item) ? find_playlist(db, item->valuestring) : NULL;
		if (!playlist) continue;
		itdb_playlist_remove(playlist);
		cJSON_AddItemToArray(playlists_removed, cJSON_Duplicate(item, 1));
	}

	progress("writing", done, total, NULL);
	int status = 0;
	gboolean written = FALSE;
	GError *save_error = NULL;
	GHashTable *artwork_before = artwork_sizes(mountpoint);
	if (!write_database(db, mountpoint, &written, &save_error)) {
		int taken_out = 0;
		if (!written) {
			/*
			 * The database on the iPod is as it was, so the files copied for
			 * it would only take up room there. Take them out, and save the
			 * rest again: the removed tracks' files are gone already.
			 */
			gboolean no_room = g_error_matches(save_error, G_FILE_ERROR, G_FILE_ERROR_NOSPC);
			for (int i = 0; i < addition_count; i++) {
				Itdb_Track *track = added_tracks[i];
				if (!track) continue;
				gchar *path = itdb_filename_on_ipod(track);
				detach_track(db, track);
				if (path && inside_music_dir(mountpoint, path)) g_unlink(path);
				g_free(path);
				added_tracks[i] = NULL;
				taken_out++;
				if (!no_room) {
					cJSON *id = cJSON_CreateNumber(i);
					add_failure(failed, "index", id, save_error->message);
					cJSON_Delete(id);
				}
			}
			if (no_room) full = TRUE;
			restore_artwork(mountpoint, artwork_before);
		}
		GError *retry_error = NULL;
		if (taken_out == 0 || !write_database(db, mountpoint, &written, &retry_error)) {
			cJSON_AddStringToObject(result, "error", save_error->message);
			status = 1;
		}
		g_clear_error(&retry_error);
		g_error_free(save_error);
	}

	for (int i = 0; i < addition_count; i++) {
		Itdb_Track *track = added_tracks[i];
		if (!track) continue;
		cJSON *a = cJSON_CreateObject();
		cJSON_AddNumberToObject(a, "index", i);
		gchar *dbid = dbid_string(track->dbid);
		cJSON_AddStringToObject(a, "dbid", dbid);
		g_free(dbid);
		gchar *path = itdb_filename_on_ipod(track);
		add_string(a, "path", path);
		g_free(path);
		cJSON_AddItemToArray(added, a);
	}
	if (full) cJSON_AddBoolToObject(result, "full", TRUE);
	g_hash_table_destroy(artwork_before);
	g_free(added_tracks);
	itdb_free(db);
	cJSON_Delete(plan);
	print_json(result);
	return status;
}

/* Sets up an empty iPod database in a folder, for tests: a stand-in iPod without the hardware. */
static int cmd_init(const gchar *mountpoint, const gchar *model_number)
{
	GError *error = NULL;
	if (!itdb_init_ipod(mountpoint, model_number, "Test iPod", &error))
		return fail_gerror("Couldn't set up the iPod", error);
	cJSON *json = cJSON_CreateObject();
	cJSON_AddBoolToObject(json, "ok", TRUE);
	print_json(json);
	return 0;
}

int main(int argc, char **argv)
{
	int answer_fd = dup(STDOUT_FILENO);
	answer = answer_fd >= 0 ? fdopen(answer_fd, "w") : NULL;
	if (!answer || dup2(STDERR_FILENO, STDOUT_FILENO) < 0) answer = stdout;

	if (argc >= 3 && strcmp(argv[1], "info") == 0) return cmd_info(argv[2]);
	if (argc >= 3 && strcmp(argv[1], "list") == 0) return cmd_list(argv[2]);
	if (argc >= 4 && strcmp(argv[1], "apply") == 0) return cmd_apply(argv[2], argv[3]);
	if (argc >= 3 && strcmp(argv[1], "flush") == 0) return cmd_flush(argv[2]);
	if (argc >= 4 && strcmp(argv[1], "init") == 0) return cmd_init(argv[2], argv[3]);
	fprintf(stderr,
		"usage: ipod-helper info|list|flush <mountpoint>\n"
		"       ipod-helper apply <mountpoint> <plan.json>\n"
		"       ipod-helper init <folder> <model number>   (sets up a stand-in iPod for tests)\n");
	return 2;
}
