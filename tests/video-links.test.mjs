import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanRichHtml } from "../lib/clean-html.js";
import { renderEmailBody } from "../lib/render-email.js";
import { sanitizeIssueHtml } from "../lib/safe-html.js";
import { getVideoHtml, readVideoLink } from "../lib/video-links.js";

// Video blocks (components/BlockVideo.jsx): the links people copy from YouTube and Vimeo, and the block as issues keep
// it, on the website and in emails. Its picture and the create_video_block action: tests/api.test.mjs.
const BLOCK = getVideoHtml({ url: "https://www.youtube.com/watch?v=abcDEF12345", imageUrl: "https://cdn.example.com/video.jpg", title: "Tour" });

test("a YouTube or Vimeo link, as copied from the address bar, Share, an embed or a phone, is the video's page", () => {
	const youtube = { provider: "youtube", id: "abcDEF12345", url: "https://www.youtube.com/watch?v=abcDEF12345" };
	for (const link of [
		"https://www.youtube.com/watch?v=abcDEF12345",
		"https://www.youtube.com/watch?v=abcDEF12345&t=42s&list=PL1",
		"  https://youtu.be/abcDEF12345?si=shared  ",
		"https://m.youtube.com/watch?v=abcDEF12345",
		"https://youtube.com/shorts/abcDEF12345",
		"https://www.youtube.com/embed/abcDEF12345?rel=0",
		"https://www.youtube.com/live/abcDEF12345",
		"https://www.youtube-nocookie.com/embed/abcDEF12345",
		"http://www.youtube.com/watch?v=abcDEF12345",
	]) {
		assert.deepEqual(readVideoLink(link), youtube, link);
	}
	assert.deepEqual(readVideoLink("https://vimeo.com/76979871"), { provider: "vimeo", id: "76979871", url: "https://vimeo.com/76979871" });
	assert.equal(readVideoLink("https://vimeo.com/channels/staffpicks/76979871").url, "https://vimeo.com/76979871");
	assert.equal(readVideoLink("https://vimeo.com/76979871/a1b2c3d4e5").url, "https://vimeo.com/76979871/a1b2c3d4e5", "unlisted, with its hash");
	assert.equal(readVideoLink("https://player.vimeo.com/video/76979871?h=a1b2c3d4e5").url, "https://vimeo.com/76979871/a1b2c3d4e5");
	assert.equal(readVideoLink("https://player.vimeo.com/video/76979871?h=<b>").url, "https://vimeo.com/76979871", "a hash that isn't one is left out");

	for (const link of [
		"",
		"youtube.com/watch?v=abcDEF12345",
		"javascript:alert(1)//youtube.com/watch?v=abcDEF12345",
		"https://www.youtube.com/watch?v=short",
		"https://www.youtube.com/watch?v=abcDEF12345%22",
		"https://www.youtube.com/@channel",
		"https://youtube.com.example.com/watch?v=abcDEF12345",
		"https://example.com/youtube.com/watch?v=abcDEF12345",
		"https://user:pass@www.youtube.com/watch?v=abcDEF12345",
		"https://www.youtube.com:8443/watch?v=abcDEF12345",
		"https://vimeo.com/about",
		"https://vimeo.com/76979871/../../evil",
		"ftp://vimeo.com/76979871",
	]) {
		assert.equal(readVideoLink(link), null, link);
	}
});

test("the block keeps its marker, link and picture through the cleaners, its title escaped, and the rest goes", () => {
	assert.equal(
		getVideoHtml({ url: "https://vimeo.com/1", imageUrl: "https://cdn.example.com/v.jpg", title: '"Hi" <b>' }),
		'<div data-video=""><a href="https://vimeo.com/1"><img src="https://cdn.example.com/v.jpg" alt="&quot;Hi&quot; &lt;b&gt;" width="600" height="338"></a></div>'
	);
	assert.equal(cleanRichHtml(BLOCK), BLOCK);
	assert.equal(sanitizeIssueHtml(BLOCK), BLOCK.replace('height="338">', 'height="338" />'), "on the website too");
	assert.equal(cleanRichHtml('<div data-video="x" onclick="alert(1)" style="color:red">A</div>'), '<div data-video="">A</div>');
	assert.equal(
		cleanRichHtml('<div data-video=""><a href="javascript:alert(1)"><img src="https://cdn.example.com/v.jpg" alt=""></a></div>'),
		'<div data-video=""><a><img src="https://cdn.example.com/v.jpg" alt=""></a></div>',
		"a link that isn't the web's loses its address"
	);
	assert.ok(!sanitizeIssueHtml('<div data-video="x">A</div>').includes('data-video="x"'));
});

test("in an email, the picture fills the column and links to the video, which readers click to watch", () => {
	const html = renderEmailBody({ format: "rich", html: `<p>Watch this:</p>${BLOCK}` });
	assert.match(
		html,
		/<div data-video=""><a href="https:\/\/www\.youtube\.com\/watch\?v=abcDEF12345"><img style="display:block;max-width:100%;height:auto;[^"]*" src="https:\/\/cdn\.example\.com\/video\.jpg" alt="Tour" width="600" height="338"><\/a><\/div>/
	);
});
