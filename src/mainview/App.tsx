import { Sidebar } from "./components/Sidebar";
import { useUi } from "./state/store";
import { AudiobooksView } from "./views/AudiobooksView";
import { DeviceView } from "./views/DeviceView";
import { MusicView } from "./views/MusicView";
import { PodcastsView } from "./views/PodcastsView";
import { ReviewView } from "./views/ReviewView";
import { SourcesView } from "./views/SourcesView";

const VIEWS = {
	device: DeviceView,
	music: MusicView,
	audiobooks: AudiobooksView,
	podcasts: PodcastsView,
	review: ReviewView,
	sources: SourcesView,
};

export default function App() {
	const page = useUi((ui) => ui.page);
	const toasts = useUi((ui) => ui.toasts);
	const View = VIEWS[page];
	return (
		<div className="app">
			<Sidebar />
			<main className="main">
				<View />
			</main>
			<div className="toasts" aria-live="polite">
				{toasts.map((toast) => (
					<div key={toast.id} className="toast">
						{toast.text}
						{toast.sub && <span className="sub">{toast.sub}</span>}
					</div>
				))}
			</div>
		</div>
	);
}
