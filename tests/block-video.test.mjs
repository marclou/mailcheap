import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BlockVideo from "../components/BlockVideo.jsx";

// The video block in the campaign editor (components/BlockVideo.jsx): its picture once it has a link, the link field
// before. Change link opens the field over the picture without touching the block, so the video stays until another
// one is added.
function render(attrs) {
	const node = { attrs: { src: "", title: "", href: "", ...attrs }, nodeSize: 1 };
	const updateAttributes = () => assert.fail("rendering never changes the block");
	return renderToStaticMarkup(createElement(BlockVideo, { node, updateAttributes, selected: false, editor: {}, getPos: () => 0 }));
}

test("a video shows its picture, with Change link and Delete, and no link field", () => {
	const html = render({ src: "https://cdn.example.com/film.png", title: "A short film", href: "https://www.youtube.com/watch?v=abc123" });
	assert.match(html, /<img src="https:\/\/cdn\.example\.com\/film\.png" alt="A short film"/);
	assert.match(html, /aria-label="Change video link"/);
	assert.match(html, /aria-label="Delete video"/);
	assert.doesNotMatch(html, /<input/);
});

test("a block without a video asks for its link, and deletes rather than cancels", () => {
	const html = render({});
	assert.match(html, /<input[^>]*aria-label="Video link"/);
	assert.match(html, /aria-label="Delete video block"/);
	assert.doesNotMatch(html, /aria-label="Cancel"|<img/);
});
