"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronLeft, Loader2 } from "lucide-react";
import { getBeehiivPublications, importFromBeehiiv } from "@/app/(app)/contacts/actions";
import InputTags from "@/components/InputTags";
import LinkHelp from "@/components/LinkHelp";
import { useContactOptions } from "@/components/ProviderContactOptions";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BEEHIIV_KEYS_URL } from "@/lib/beehiiv-rules";
import { formatNumber } from "@/lib/format";
import { CONSENT_TEXT } from "@/lib/import-checks";
import { toast } from "@/lib/toast";

// The import dialog's other way in: a beehiiv API key instead of a file. The key goes to MailCheap to list what it
// reaches, then again with what to bring, and the import runs in the background, which the contacts page follows
// (CardImports). It's never kept in the browser. onBack: the file's drop zone again. onStarted: the dialog can close.
export default function FormImportBeehiiv({ newsletter, onBack, onStarted }) {
	const router = useRouter();
	const { tags: tagOptions } = useContactOptions();
	const [key, setKey] = useState("");
	const [publications, setPublications] = useState(null);
	const [publicationId, setPublicationId] = useState("");
	const [withSubscribers, setWithSubscribers] = useState(true);
	const [withPosts, setWithPosts] = useState(newsletter?.hasWebsite === true);
	const [tags, setTags] = useState([]);
	const [hasConsent, setHasConsent] = useState(false);
	const [isPending, startTransition] = useTransition();
	const publication = publications?.find(({ id }) => id === publicationId);
	const canImport = Boolean(publication) && (withSubscribers ? hasConsent : withPosts);

	function findPublications() {
		startTransition(async () => {
			const result = await getBeehiivPublications(key);
			if (result?.error) return void toast.error(result.error);
			if (result.publications.length === 0) return void toast.error("This key has no publication");
			setPublications(result.publications);
			setPublicationId(result.publications[0].id);
		});
	}

	function start() {
		startTransition(async () => {
			const result = await importFromBeehiiv({
				newsletterId: newsletter.id,
				key,
				publicationId,
				subscribers: withSubscribers,
				posts: withPosts,
				tags,
				consent: hasConsent,
			});
			if (result?.error) return void toast.error(result.error);
			setKey("");
			router.refresh();
			onStarted();
		});
	}

	function submit(event) {
		event.preventDefault();
		if (isPending) return;
		if (!publications) findPublications();
		else if (canImport) start();
	}

	return (
		<form onSubmit={submit} className="contents">
			<div className="-mx-4 min-h-0 overflow-y-auto px-4 pb-1">
				{publications ? (
					<div className="flex flex-col gap-5">
						<div className="flex flex-col gap-1.5">
							<span className="text-sm font-medium">Publication</span>
							<Select value={publicationId} onValueChange={setPublicationId}>
								<SelectTrigger className="h-9 w-full" aria-label="Publication">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{publications.map(({ id, name }) => (
										<SelectItem key={id} value={id}>
											{name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<fieldset className="flex flex-col gap-2.5">
							<legend className="mb-2 text-sm font-medium">What to bring</legend>
							<Check isChecked={withSubscribers} onChange={setWithSubscribers}>
								{publication?.subscribers > 0 ? `Subscribers (${formatNumber(publication.subscribers)} active)` : "Subscribers"}
							</Check>
							{newsletter?.hasWebsite && (
								<Check isChecked={withPosts} onChange={setWithPosts}>
									Posts, published on your website
								</Check>
							)}
						</fieldset>
						{withSubscribers && (
							<>
								<div className="flex flex-col gap-1.5">
									<span className="text-sm font-medium">Tag everyone</span>
									<InputTags value={tags} onChange={setTags} suggestions={tagOptions} maxSuggestions={6} max={10} placeholder="Optional, e.g. from-beehiiv" />
								</div>
								<Check isChecked={hasConsent} onChange={setHasConsent}>
									{CONSENT_TEXT}
								</Check>
							</>
						)}
					</div>
				) : (
					<div className="flex flex-col gap-1.5">
						<label htmlFor="beehiiv-key" className="text-sm font-medium">
							beehiiv API key
						</label>
						<Input
							id="beehiiv-key"
							type="password"
							value={key}
							onChange={(event) => setKey(event.target.value)}
							autoComplete="off"
							autoFocus
							spellCheck={false}
							data-1p-ignore
							data-lpignore="true"
						/>
						<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
							<a
								href={BEEHIIV_KEYS_URL}
								target="_blank"
								rel="noopener noreferrer"
								className="inline-flex items-center gap-1 transition-colors duration-150 hover:text-foreground"
							>
								Create one in beehiiv, with read only access
								<ArrowUpRight className="size-3.5" />
							</a>
							<LinkHelp article="importing-contacts" section="from-beehiiv" />
						</div>
					</div>
				)}
			</div>
			<DialogFooter className="sm:justify-between">
				<Button type="button" variant="ghost" onClick={publications ? () => setPublications(null) : onBack} disabled={isPending} className="text-muted-foreground">
					<ChevronLeft data-icon="inline-start" />
					Back
				</Button>
				<Button type="submit" disabled={isPending || (publications ? !canImport : !key.trim())} className="min-w-24">
					{isPending ? <Loader2 className="animate-spin" /> : publications ? "Import" : "Continue"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function Check({ isChecked, onChange, children }) {
	return (
		<label className="flex items-start gap-2.5 text-sm">
			<input type="checkbox" checked={isChecked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 size-4 shrink-0 accent-foreground" />
			{children}
		</label>
	);
}
