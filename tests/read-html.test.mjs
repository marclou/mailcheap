import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse, serialize } from "parse5";
import { fillMergeTags } from "../lib/merge-tags.js";
import { readHtml } from "../lib/read-html.js";

// What the content check reads of an email's HTML (lib/read-html.js): every word a mail app could show and every host
// its links go to, by the HTML standard's own rules, so nothing shows in an email that the check didn't read.
describe("reading an email's HTML", () => {
	test("words a simpler reading skips are read: a preheader, a stray head, what a style hides or prints, comments Outlook reads", () => {
		const { text, links } = readHtml(
			[
				"<html><head><title>Monthly notes</title><style>p::after { content: 'Call us today' } .a { color: red }</style></head><body>",
				'<div data-preheader style="display:none">Your account is locked</div>',
				"<head>Confirm your details</head>",
				'<p style="font-size:0">Hidden pitch</p>',
				"<p>&#80;&#97;ssword &amp; card number</p>",
				'<img src="https://images.example.com/a.png" alt="Verify now">',
				'<input value="Sign in" placeholder="Card number">',
				'<!--[if mso]><p>Only in Outlook <a href="https://outlook-only.example.net/x">here</a></p><![endif]-->',
				"<!-- an ordinary comment -->",
				"<noscript><p>Without scripts</p></noscript><template><p>In a template</p></template>",
				"<script>var never = 'shown';</script>",
				"</body></html>",
			].join("\n")
		);
		const read = [
			"Monthly notes",
			"Call us today",
			"Your account is locked",
			"Confirm your details",
			"Hidden pitch",
			"Password & card number",
			"Verify now",
			"Sign in",
			"Card number",
			"Only in Outlook here (https://outlook-only.example.net/x)",
			"Without scripts",
			"In a template",
		];
		for (const words of read) assert.ok(text.includes(words), words);
		for (const words of ["color: red", "an ordinary comment", "never"]) assert.ok(!text.includes(words), words);
		assert.deepEqual(links, ["outlook-only.example.net"], "a picture's host isn't a link");
	});

	test("every link's host is read, however it's written, with its merge tags' fallbacks", () => {
		const { text, links } = readHtml(
			[
				'<base href="https://base.example.com/dir/">',
				'<a href="page">Relative</a>',
				"<a href=https://unquoted.example.org/x>Unquoted</a>",
				"<a href='HTTPS://Single.Example.org'>Single</a>",
				'<a href="https&#58;//entity.example.org/">Entity</a>',
				'<a href=" //relative.example.org/x ">Scheme</a>',
				'<a href="https://{{plan|shop}}.example.net/{{plan}}">Tag</a>',
				'<a href="mailto:someone@mail.example.org">Write</a>',
				'<area href="https://area.example.org"><form action="https://form.example.org/post"><button formaction="https://button.example.org">Go</button></form>',
				'<svg><a xlink:href="https://svg.example.org"><text>Drawn</text></a></svg>',
				'<link rel="stylesheet" href="https://styles.example.org/a.css">',
			].join("\n")
		);
		assert.deepEqual(links, [
			"base.example.com",
			"unquoted.example.org",
			"single.example.org",
			"entity.example.org",
			"relative.example.org",
			"shop.example.net",
			"area.example.org",
			"form.example.org",
			"button.example.org",
			"svg.example.org",
		]);
		assert.match(text, /Tag \(https:\/\/\{\{plan\|shop\}\}\.example\.net\/\{\{plan\}\}\)/, "merge tags as written");
		assert.match(text, /Write \(mailto:someone@mail\.example\.org\)/);
		assert.deepEqual(readHtml('<a href="/relative">Here</a> <a href="#top">Top</a>').links, [], "a link to nowhere goes nowhere");
	});

	test("text keeps its order, its paragraphs and its lists", () => {
		const { text } = readHtml("<h1>Title</h1><p>One<br>two</p><ul><li>First</li><li>Second</li></ul><p>End   of\n it</p>");
		assert.equal(text, "Title\n\nOne\ntwo\n\n• First\n\n• Second\n\nEnd of\nit");
		assert.equal(readHtml(`${"<div>".repeat(50_000)}Deep`).text, "Deep", "however deep it nests");
		assert.deepEqual(readHtml(null), { text: "", links: [], hasTagInMarkup: false, hasOddMarkup: false });
	});

	test("a whole HTML email whose source MailCheap would add to inside a comment or an attribute is told, and so is a frameset", () => {
		const fine = [
			"<p>No body at all</p>",
			'<html><head><title>Notes</title></head><body style="margin:0" class="a">Hi</body></html>',
			"<p>Before</p><body>A second body, which mail apps pass over</body>",
			"<p>Text, then its end</p></body></html>",
			"<body><script>var text = '<body>';</script><p>After a first, real one</p></body>",
		];
		for (const html of fine) assert.equal(readHtml(html, { isDocument: true }).hasOddMarkup, false, html);
		const odd = [
			'<div data-x="<body>Hidden until the footer goes in">Hello</div>',
			"<!-- <body> Hidden until the footer goes in --><p>Hello</p>",
			"<title><body></title><p>Hello</p>",
			'<body title="a > b">Its tag ends later than it looks</body>',
			'<p>Hello</p></span title="</body>Hidden until the footer goes in">',
			"<p>Hello</p><!-- </body> --></body>",
			"<body><script>var text = '</body>';</script><p>Hello</p></body>",
			'<bodyguard>Hello</bodyguard><i title="<body class=x>">Later</i>',
		];
		for (const html of odd) {
			assert.equal(readHtml(html, { isDocument: true }).hasOddMarkup, true, html);
			assert.equal(readHtml(html).hasOddMarkup, false, `in an issue MailCheap lays out, nothing is added there: ${html}`);
		}
		assert.equal(readHtml("<frameset><frame>Words no reading shows</frameset>").hasOddMarkup, true);
		assert.equal(readHtml(`${"<body ".repeat(100_000)}`, { isDocument: true }).hasOddMarkup, false, "read once, however many it opens");
	});

	test("a merge tag in an element's text or a quoted attribute is fine, and one in the markup itself is told", () => {
		const fine = [
			"<p>Hi {{first_name|there}}, your {{plan}} plan. I <3 {{plan|a > b}}</p>",
			'<a href="https://example.com/r/{{code}}" title=\'{{plan|"x"}}\'>Open</a>',
			"<title>{{subject}}</title><textarea>{{plan}}</textarea>",
			'<a href="{{unsubscribe_url}}">Unsubscribe</a>\r\n<p>{{plan}}</p>',
			"<p>No tags, only {{ braces }} and <b>bold</b></p>",
			"<td align=right><a href={{unsubscribe_url}} style=color:#1a73e9>Unsubscribe</a></td>",
		];
		for (const html of fine) assert.equal(readHtml(html).hasTagInMarkup, false, html);
		const inMarkup = [
			"<a href=https://example.com/{{code}}>Unquoted</a>",
			"<a href={{email}}>Unquoted, a reader's value</a>",
			"<a href={{ unsubscribe_url }}>Unquoted, not MailCheap's own link</a>",
			"<a href={{keep_url}} https://example.net>Empty in an issue, the next word would be the link</a>",
			"<a href={{confirm_url}} https://example.net>The same</a>",
			"<a {{unsubscribe_url}}>A link as an attribute's name</a>",
			"<!-- {{unsubscribe_url}} -->",
			'<a {{plan|href}}="https://example.com">An attribute\'s name</a>',
			"<{{plan|b}}>A tag's name</b>",
			"<p>Text <{{plan}}{{code|b}}> after two</p>",
			"<!-- {{plan|-->}} in a comment -->",
			"<!--[if mso]><p>{{plan}}</p><![endif]-->",
			"<style>.a{} {{plan}}</style>",
			"<script>{{plan}}</script>",
			'<p {{plan|title="}}>Swallowed</p><p x="">',
			'<p title="{{plan|"}}">Closed early</p>',
			"<p>Across {{plan|<b>bold</b>}} elements</p>",
			"<p>a</x>b {{plan|</x>}}</p>",
			"<p>I <{{plan|}}{{code|}}b> two</p>",
			'<title>Notes</tit{{plan|}}le><a href="https://example.net">Out of the title</a></title>',
			"<textarea></{{plan|}}textarea>",
			'<svg><text>a<![CDATA[ x ]]{{plan|}}> <a href="https://example.net">y</a> ]]></text></svg>',
			"<svg><text>Hi {{first_name}}</text></svg>",
		];
		for (const html of inMarkup) assert.equal(readHtml(html).hasTagInMarkup, true, html);

		const started = performance.now();
		for (const html of [`<p>${"{{plan}}".repeat(60_000)}</p>`, `<p>${"{{plan}} and ".repeat(40_000)}</p>`, `<p title="${"{{plan}} ".repeat(50_000)}">Hi</p>`]) {
			assert.equal(readHtml(html).hasTagInMarkup, false);
		}
		assert.ok(performance.now() - started < 5000, "each tag is looked at once");
	});

	test("where a merge tag is fine, nothing it prints changes the email's markup", () => {
		const fields = [{ key: "plan", type: "text" }];
		const shape = (html) => serialize(parse(html)).replace(/>[^<]*/g, ">").replace(/="[^"]*"/g, "");
		const html =
			'<div class="{{plan}}"><p>Hi {{plan|a > b}}, <a href="https://example.com/{{plan}}" title=\'{{plan|"x"}}\'>{{plan}}</a></p><textarea>{{plan}}</textarea>&am{{plan|p;}}lt;b></div>';
		assert.equal(readHtml(html).hasTagInMarkup, false);
		const values = ['"><script>x</script><p title="', "' onclick='x", "--><!--", "</textarea></div><a href=x>", "p;lt;b&gt;", ""];
		for (const plan of values) {
			const filled = fillMergeTags(html, { values: { plan }, contactFields: fields, isHtml: true });
			assert.equal(shape(filled), shape(html), plan);
			assert.equal(shape(fillMergeTags(html, { contactFields: fields, isHtml: true })), shape(html), "with fallbacks");
		}

		const footer = "<p><a href={{unsubscribe_url}} title=Leave>Unsubscribe</a> <b>Bye</b></p>";
		assert.equal(readHtml(footer).hasTagInMarkup, false);
		for (const link of ["https://news.example.com/unsubscribe?c=abc&n=1", "#"]) {
			assert.equal(shape(footer.replaceAll("{{unsubscribe_url}}", link)), shape(footer), link);
		}
	});
});
