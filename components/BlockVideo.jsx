"use client";

import { useEffect, useRef, useState } from "react";
import { Node } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { Loader2, SquarePlay, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { deleteBlock } from "@/lib/editor-undo-delete";
import { VIDEO_LINK_ERROR, readVideoLink } from "@/lib/video-links";
import { cn } from "@/lib/utils";

// A video in the editor: its link to paste while it has none, then its picture with the play button MailCheap drew on
// it (create_video_block), which readers click to watch it. A click selects it, and Backspace deletes it.
export default function BlockVideo({ node, updateAttributes, selected, editor, getPos }) {
	const { src, title } = node.attrs;
	const [link, setLink] = useState("");
	const [error, setError] = useState("");
	const [isAdding, setIsAdding] = useState(false);
	const inputRef = useRef(null);

	// A slash command gives the editor its focus back a frame later (Tiptap's focus command), so the link takes it after.
	useEffect(() => {
		if (src) return;
		const frame = requestAnimationFrame(() => inputRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [src]);

	async function add() {
		if (!readVideoLink(link)) return setError(VIDEO_LINK_ERROR);
		setError("");
		setIsAdding(true);
		try {
			const response = await fetch("/api/videos", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ url: link.trim() }),
			});
			const video = await response.json().catch(() => ({}));
			if (!response.ok || !video.imageUrl) throw new Error(video.error || "Couldn't add the video, try again");
			if (editor.isDestroyed) return;
			updateAttributes({ href: video.url, src: video.imageUrl, title: video.title });
			goPast();
		} catch (addError) {
			setError(addError.message);
		} finally {
			setIsAdding(false);
		}
	}

	// Writing goes on after the block.
	function goPast() {
		const pos = getPos();
		if (typeof pos !== "number") return;
		editor
			.chain()
			.focus()
			.command(({ tr }) => Boolean(tr.setSelection(Selection.near(tr.doc.resolve(pos + node.nodeSize)))))
			.run();
	}

	function select() {
		const pos = getPos();
		if (typeof pos === "number") editor.chain().focus().setNodeSelection(pos).run();
	}

	function remove() {
		const pos = getPos();
		if (typeof pos === "number") deleteBlock(editor, pos);
	}

	if (src) {
		return (
			<NodeViewWrapper data-video="" data-selected={selected || undefined} onClick={select} className="cursor-pointer">
				{/* eslint-disable-next-line @next/next/no-img-element -- the picture emails show, as they show it */}
				<img src={src} alt={title} width={600} height={338} draggable={false} />
				<span className="sr-only">Video</span>
			</NodeViewWrapper>
		);
	}

	return (
		<NodeViewWrapper className="my-6">
			<div className="rounded-xl border border-dashed px-3 py-3">
				<div className="flex items-center gap-2">
					<SquarePlay className="ml-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<Input
						ref={inputRef}
						value={link}
						onChange={(event) => setLink(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								if (!isAdding) add();
							}
							if (event.key === "Escape") {
								event.preventDefault();
								goPast();
							}
						}}
						placeholder="Paste a YouTube or Vimeo link"
						aria-label="Video link"
						aria-invalid={Boolean(error) || undefined}
						disabled={isAdding}
						className="h-8 flex-1"
					/>
					<Button size="sm" onMouseDown={(event) => event.preventDefault()} onClick={add} disabled={isAdding || !link.trim()}>
						{isAdding && <Loader2 className="animate-spin" aria-hidden="true" />}
						Add video
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						onMouseDown={(event) => event.preventDefault()}
						onClick={remove}
						aria-label="Delete video block"
						title="Delete video block"
						className="hover:text-destructive"
					>
						<Trash2 />
					</Button>
				</div>
				<p aria-live="polite" className={cn("px-1 text-xs text-destructive", error && "pt-2")}>
					{error}
				</p>
			</div>
		</NodeViewWrapper>
	);
}

// <div data-video><a href="video"><img src="picture" alt="title"></a></div> (lib/video-links.js), the link and picture
// as attributes. isNew: added from the slash menu, never saved.
export const VideoBlock = Node.create({
	name: "videoBlock",
	group: "block",
	atom: true,
	selectable: true,
	draggable: false,

	addAttributes() {
		return {
			href: { default: "", rendered: false, parseHTML: (element) => element.querySelector("a")?.getAttribute("href") ?? "" },
			src: { default: "", rendered: false, parseHTML: (element) => element.querySelector("img")?.getAttribute("src") ?? "" },
			title: { default: "", rendered: false, parseHTML: (element) => element.querySelector("img")?.getAttribute("alt") ?? "" },
			isNew: { default: false, rendered: false, parseHTML: () => false },
		};
	},

	parseHTML() {
		return [{ tag: "div[data-video]", priority: 60 }];
	},

	renderHTML({ node }) {
		const { href, src, title } = node.attrs;
		if (!src) return ["div", { "data-video": "" }];
		return ["div", { "data-video": "" }, ["a", { href }, ["img", { src, alt: title, width: "600", height: "338" }]]];
	},

	renderText({ node }) {
		return node.attrs.href;
	},

	// Typing and pasting into its link stay there; a block dragged by its grip still lands through ProseMirror.
	addNodeView() {
		const { editor } = this;
		return ReactNodeViewRenderer(BlockVideo, {
			stopEvent: ({ event }) => {
				const isDrag = event.type.startsWith("drag") || event.type === "drop";
				return !isDrag || (!editor.view.dragging && event.target instanceof HTMLInputElement);
			},
		});
	},
});
