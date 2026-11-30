const PATHS = {
	ipod: (
		<>
			<rect x="5" y="2.5" width="14" height="19" rx="3" />
			<rect x="8" y="5.5" width="8" height="5" rx="1" />
			<circle cx="12" cy="15.5" r="2.8" />
		</>
	),
	logo: (
		<>
			<rect x="5" y="2.5" width="14" height="19" rx="3" />
			<circle cx="12" cy="15" r="3.5" />
			<path d="M8.5 6.5h7" />
		</>
	),
	music: (
		<>
			<path d="M9 18V5l11-2v13" />
			<circle cx="6" cy="18" r="3" />
			<circle cx="17" cy="16" r="3" />
		</>
	),
	book: (
		<>
			<path d="M2 5h7a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H2z" />
			<path d="M22 5h-7a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h8z" />
		</>
	),
	podcast: (
		<>
			<rect x="9" y="2.5" width="6" height="11" rx="3" />
			<path d="M5 11a7 7 0 0 0 14 0" />
			<path d="M12 18v3.5" />
		</>
	),
	folder: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />,
	feed: (
		<>
			<path d="M5 11a8 8 0 0 1 8 8" />
			<path d="M5 5a14 14 0 0 1 14 14" />
			<circle cx="6" cy="18" r="1.5" />
		</>
	),
	plug: (
		<>
			<path d="M12 22v-5" />
			<path d="M9 8V2" />
			<path d="M15 8V2" />
			<path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />
		</>
	),
	sliders: (
		<>
			<path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
			<circle cx="16" cy="7" r="2" />
			<circle cx="10" cy="17" r="2" />
		</>
	),
	sync: (
		<>
			<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
			<path d="M4 4v4h4" />
			<path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
			<path d="M20 20v-4h-4" />
		</>
	),
	eject: (
		<>
			<path d="M12 5l7 8H5z" />
			<path d="M5 18h14" />
		</>
	),
	check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
	alert: (
		<>
			<path d="M12 3.5l9.5 16.5h-19z" />
			<path d="M12 10v4.5M12 17.5h.01" />
		</>
	),
	plus: <path d="M12 5v14M5 12h14" />,
	back: <path d="M19 12H5M11 6l-6 6 6 6" />,
	up: <path d="M7 17L17 7M9 7h8v8" />,
	refresh: (
		<>
			<path d="M20 11a8 8 0 1 0-2.3 5.7" />
			<path d="M20 4v7h-7" />
		</>
	),
	search: (
		<>
			<circle cx="11" cy="11" r="7" />
			<path d="M20 20l-3.5-3.5" />
		</>
	),
	x: <path d="M6 6l12 12M18 6L6 18" />,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, stroke = 1.8 }: { name: IconName; size?: number; stroke?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={stroke}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{PATHS[name]}
		</svg>
	);
}
