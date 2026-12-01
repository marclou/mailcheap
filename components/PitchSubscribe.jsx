import AvatarNewsletter from "@/components/AvatarNewsletter";
import FormSubscribe from "@/components/FormSubscribe";
import { MIN_READERS_SHOWN, fillReaders } from "@/lib/reader-texts";

// newsletter: from toSubscribePitch (lib/archive-data.js). Small lists get the name instead of their count.
export default function PitchSubscribe({ newsletter, readers, titleAs: Title = "h2" }) {
	const { texts } = newsletter;

	return (
		<div className="flex flex-col items-center text-center">
			<AvatarNewsletter newsletter={newsletter} size={48} className="rounded-xl" />
			<Title className="mt-4 text-xl font-theme-heading text-balance">
				{readers >= MIN_READERS_SHOWN ? fillReaders(texts.join, readers) : newsletter.name}
			</Title>
			{newsletter.description && (
				<p className="mt-2 max-w-sm text-muted-foreground text-pretty">{newsletter.description}</p>
			)}
			<FormSubscribe newsletter={newsletter} className="mt-6 max-w-sm" />
			<p className="mt-3 text-xs text-muted-foreground">{texts.free}</p>
		</div>
	);
}
