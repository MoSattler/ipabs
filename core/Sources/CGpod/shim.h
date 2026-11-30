#ifndef CGPOD_SHIM_H
#define CGPOD_SHIM_H

#ifndef __APPLE__
#define _GNU_SOURCE /* syncfs */
#endif

#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <gpod/itdb.h>

/*
 * Waits until everything written to a volume is on the device itself, folder
 * changes included, and has the drive write out its own cache too. A write
 * returns once the computer has the data, which can be long before a slow iPod
 * has it. Returns 0, or an errno value.
 */
static inline int cgpod_flush_volume(const char *mountpoint)
{
#ifdef __APPLE__
	return sync_volume_np(mountpoint, SYNC_VOLUME_FULLSYNC | SYNC_VOLUME_WAIT);
#else
	int fd = open(mountpoint, O_RDONLY | O_DIRECTORY);
	if (fd < 0) return errno;
	int status = syncfs(fd) == 0 && fsync(fd) == 0 ? 0 : errno;
	close(fd);
	return status;
#endif
}

/* Waits until a file's contents are on the device. Returns 0, or an errno value. */
static inline int cgpod_flush_file(const char *path)
{
	int fd = open(path, O_RDONLY);
	if (fd < 0) return errno;
	int status = fsync(fd) == 0 ? 0 : errno;
	close(fd);
	return status;
}

#endif
