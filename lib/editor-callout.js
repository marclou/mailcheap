import { Node } from "@tiptap/core";
import { readBoxColor } from "@/lib/callouts";

// A box around any blocks, in one of its colors (lib/callouts.js), null for gray. It renders the archive's markup, so
// the editor shows it exactly as readers will.
export const Callout = Node.create({
	name: "callout",
	group: "block",
	content: "block+",
	defining: true,

	addAttributes() {
		return {
			color: {
				default: null,
				parseHTML: (element) => {
					const color = readBoxColor(element.getAttribute("data-color"));
					return color === "gray" ? null : color;
				},
				renderHTML: ({ color }) => (readBoxColor(color) === "gray" ? {} : { "data-color": readBoxColor(color) }),
			},
		};
	},

	parseHTML() {
		return [{ tag: "div[data-callout]" }];
	},

	renderHTML({ HTMLAttributes }) {
		return ["div", { "data-callout": "", ...HTMLAttributes }, 0];
	},
});
