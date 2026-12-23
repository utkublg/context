// The link-preview card (og:image): the headline next to the memory card, 1200x630.
// public/og.png is generated from this (see README); the Worker never serves the SVG itself.
import { crab } from "./crab";

const figure = crab("happy").replace(/<svg[^>]*>|<\/svg>/g, "");

export const OG_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
<rect width="1200" height="630" fill="#4a2f8f"/>
<g font-family="Unbounded" fill="#ffffff">
<text x="72" y="122" font-size="34" font-weight="800" letter-spacing="-1" fill="#f5b544">Context</text>
<g font-size="66" font-weight="900" letter-spacing="-3">
<text x="72" y="232">One memory</text>
<text x="72" y="308">for all your</text>
<text x="72" y="384">AI apps.</text>
</g>
</g>
<g font-family="Onest" font-size="31" font-weight="500" fill="#ffffff"><text x="72" y="486">Tell ChatGPT something once. Claude,</text><text x="72" y="528">Gemini and Grok know it too.</text></g>
<g transform="translate(748 96)">
<path d="M30 0 H350 a30 30 0 0 1 30 30 V376 a62 62 0 0 1 -62 62 H30 a30 30 0 0 1 -30 -30 V30 a30 30 0 0 1 30 -30Z" fill="#f5b544"/>
<path d="M0 396 v12 a30 30 0 0 0 30 30 H318 a62 62 0 0 0 62 -62 v-14 a62 62 0 0 1 -62 62 H30 a30 30 0 0 1 -30 -28Z" fill="#c98d2a"/>
<rect x="26" y="26" width="328" height="318" rx="18" fill="#241748"/>
<g transform="translate(46 74) scale(1.3)">${figure}</g>
<text x="30" y="391" font-family="Pixelify Sans" font-weight="600" font-size="30" fill="#1d1630">Memory card</text>
</g>
</svg>`;
