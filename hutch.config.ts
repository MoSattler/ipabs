// @hutch cli=0.30.0 cottontail=0.7.3
export default {
	scripts: {
		install: ["hutch", "install", "--frozen-lockfile"],
		// The iPod helper: libgpod (macOS builds it; Linux uses the distro's), then the helper itself.
		native: "sh native/scripts/build-libgpod.sh && make -C native/ipod-helper",
		start: "hutch run native && hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun dev",
		dev: "hutch run native && hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun dev --watch",
		"dev:hmr": ["hutch", "pm", "exec", "--", "concurrently", "hutch run hmr", "hutch run start"],
		hmr: "hutch electrobun prepare && hutch pm exec -- vite --port 5174",
		typecheck: "hutch electrobun prepare && hutch pm exec -- tsc",
		test: ["hutch", "test"],
		build: "hutch run native && hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun build --env=stable",
		"build:canary": "hutch run native && hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun build --env=canary",
	},
	electrobun: {
		version: "2.0.7",
	},
};
