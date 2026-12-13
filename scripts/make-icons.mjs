import sharp from 'sharp';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#2a1b5e"/><stop offset="0.45" stop-color="#d9447a"/><stop offset="0.75" stop-color="#ff9e4a"/><stop offset="1" stop-color="#ffd27a"/></linearGradient>
<linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b6f8f"/><stop offset="1" stop-color="#0a2c45"/></linearGradient>
</defs>
<rect width="512" height="512" rx="0" fill="url(#sky)"/>
<circle cx="256" cy="330" r="96" fill="#ffe7a8" opacity="0.95"/>
<rect y="350" width="512" height="162" fill="url(#sea)"/>
<g fill="#160d24">
<path d="M150 512 C160 420 170 330 205 250 L214 254 C182 330 176 420 172 512Z"/>
<path d="M208 250 C170 230 120 236 86 270 C130 250 170 252 204 262Z"/>
<path d="M208 250 C200 210 170 180 130 176 C170 196 190 220 200 258Z"/>
<path d="M210 250 C230 205 270 190 312 196 C270 206 244 228 216 260Z"/>
<path d="M210 252 C255 240 300 256 324 290 C290 266 252 260 214 262Z"/>
<path d="M208 252 C196 270 182 300 180 330 C176 300 184 270 200 248Z"/>
</g>
<text x="256" y="120" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="88" font-weight="900" fill="#fff" letter-spacing="6">SOLANA</text>
<text x="256" y="190" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="60" font-weight="300" fill="#ffe0f0" letter-spacing="30">BAY</text>
</svg>`;
for (const s of [192, 512]) await sharp(Buffer.from(svg)).resize(s, s).png().toFile(`public/icons/icon-${s}.png`);
console.log('icons ok');
