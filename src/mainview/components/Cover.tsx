import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { Requests } from "../../shared/rpc";
import { api } from "../api";
import { tileColour } from "../format";

type Kind = Requests["getCover"]["params"]["kind"];

/** How long a tile is on screen before its cover is asked for, so scrolling past rows doesn't ask for each. */
const ON_SCREEN_MS = 150;

/** Every cover asked for while the window is open, by kind and id, so each is asked for once. */
const asked = new Map<string, Promise<string | null>>();
/** The answers that are in: a data URL, or null for an item without a cover. */
const answers = new Map<string, string | null>();

function ask(kind: Kind, id: string, key: string): Promise<string | null> {
	let answer = asked.get(key);
	if (!answer) {
		answer = api
			.getCover({ kind, id })
			.catch(() => null)
			.then((url) => {
				answers.set(key, url);
				return url;
			});
		asked.set(key, answer);
	}
	return answer;
}

/**
 * An album's, book's or show's cover, from its source. Until it's in, and for
 * items without one, a tile in the title's colour stands in. `style` is the
 * tile's, such as a bigger font for a bigger tile.
 */
export function Cover({ kind, id, title, size, style }: { kind: Kind; id: string; title: string; size?: number; style?: CSSProperties }) {
	const key = `${kind}:${id}`;
	const tile = useRef<HTMLSpanElement>(null);
	const [came, setCame] = useState<{ key: string; url: string | null } | null>(null);
	const url = came?.key === key ? came.url : answers.get(key);

	useEffect(() => {
		const element = tile.current;
		if (!element || answers.has(key)) return;
		let live = true;
		let wait: ReturnType<typeof setTimeout> | undefined;
		const observer = new IntersectionObserver((entries) => {
			clearTimeout(wait);
			if (!entries.at(-1)?.isIntersecting) return;
			wait = setTimeout(() => {
				observer.disconnect();
				void ask(kind, id, key).then((found) => live && setCame({ key, url: found }));
			}, ON_SCREEN_MS);
		});
		observer.observe(element);
		return () => {
			live = false;
			clearTimeout(wait);
			observer.disconnect();
		};
	}, [kind, id, key]);

	const box = size ? { width: size, height: size } : undefined;
	if (url) return <img className="tile" src={url} alt="" style={box} />;
	return (
		<span ref={tile} className="tile" aria-hidden="true" style={{ ...box, ...style, background: tileColour(title) }}>
			{title}
		</span>
	);
}
