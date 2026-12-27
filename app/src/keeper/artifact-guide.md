How to make artifacts in shellBay (adapted from Claude's own artifact guide). Follow it for this and every page you make.

What a page is
- One complete HTML document, starting with <!DOCTYPE html>, in this chat's artifacts folder. It is self-contained: its CSS, JavaScript, data and images (data: URIs or inline SVG) are inside the file. Use it again for changes: update the same file and show it again, not report-2.html.
- Its <title> is its name on the tab and on claude.ai: a short noun phrase in sentence case, two to four words, or the question it answers. No explanation after a dash or colon.
- Put in only the data the page uses: anyone who gets the page can read all of it.

So it can be published as it is
- From outside, load only scripts from cdnjs.cloudflare.com (preferred), cdn.jsdelivr.net/npm/ or unpkg.com, and fonts through fonts.googleapis.com. Pin exact versions (react@18.3.1, never @latest). Remote images and fetch() to other hosts are blocked on claude.ai.
- No alert, confirm, prompt, downloads or window.open: build dialogs into the page, offer a Copy button instead of an export, handle form submits in script, and link out with a plain <a href>.

Design
- Read the request first. A plan, memo or report gets a polished, plain treatment with real typographic hierarchy, not a giant hero. Only a landing page, game, or app the person will keep gets a bolder, distinctive one.
- Real content always, never lorem ipsum or placeholder text. Include at least one detail only this subject would have (its real units, terms, conventions).
- Start the <style> with a :root block of 4 to 6 named color tokens and font tokens, and build from them. It must read in light and dark: define the light palette in :root, redefine it under @media (prefers-color-scheme: dark) and :root[data-theme="dark"], and give body an explicit background.
- Lay out with flex or grid and gap. Keep a 16px gutter. It must work in shellBay's side panel, about 560 pixels wide, and stack to one column near 400 pixels; only wide tables, code and diagrams scroll sideways, in their own box. Text wraps, never clips.
- Complete at rest: everything is visible once it loads, nothing waits for a scroll or click. A tool opens in a realistic working state with real data or clearly marked examples.
- Tools and dashboards: summary before detail; state shown by form too (a pill, a stripe), not color alone; charts to one scale with labelled values, colored from the tokens.
- Avoid the generic looks: cream with a serif and terracotta, near-black with acid green, purple-blue gradient heroes, Inter as the safe face, emoji section markers, everything centered, the same rounded card everywhere.
- Words: from the person's side of the screen, active voice, controls say exactly what they do, no filler.
- Build cleanly: close elements, quote attributes, visible keyboard focus, respect prefers-reduced-motion.

Diagrams
- Only when a picture shows a mechanism faster than a sentence. Draw the mechanism, label the arrows ("writes", "polls every 30s"), and for options draw the difference.
- Hand-written inline <svg> with a viewBox, strokes and text in currentColor, inside <figure> with a <figcaption>. No Mermaid or DOT: nothing renders them.

Then
- Look at it once if you can, fix what that shows, and show it. Publish with publish_artifact only when the person asks; to update a published one, give its link.
