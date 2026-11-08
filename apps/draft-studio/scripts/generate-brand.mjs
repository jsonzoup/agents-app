import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

// Vector artwork is the source of truth. No external generation service or key.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = path.join(root, "public", "brand");
await mkdir(directory, { recursive: true });
const mark = await readFile(path.join(directory, "mark.svg"));
const logo = await readFile(path.join(directory, "logo.svg"));
await sharp(logo, { density: 144 }).png().toFile(path.join(directory, "logo.png"));
await sharp(mark).resize(512, 512).png().toFile(path.join(directory, "mark.png"));
const touch = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180"><rect width="180" height="180" rx="38" fill="#FAF8F3"/><svg x="20" y="20" width="140" height="140" viewBox="0 0 64 64">${mark.toString().replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")}</svg></svg>`);
await sharp(touch).png().toFile(path.join(root, "app", "apple-icon.png"));
// A dedicated small-size silhouette omits the two tiny dots and nib facets.
const favicon = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#FAF8F3"/><path d="M36 9C34 20 16 27 16 40a18 18 0 0 0 36 0C52 27 41 20 36 9Z" fill="#202622"/><path d="m27 46 14-20-7 23-3-8Z" fill="#FAF8F3"/><circle cx="15" cy="17" r="5" fill="#B66846"/></svg>`);
await writeFile(path.join(directory, "favicon.svg"), favicon);
await writeFile(path.join(root, "app", "icon.svg"), favicon);
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map(size => sharp(favicon).resize(size, size).png().toBuffer()));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
images.forEach((image, index) => {
  const entry = 6 + index * 16;
  header[entry] = sizes[index]; header[entry + 1] = sizes[index];
  header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(image.length, entry + 8); header.writeUInt32LE(offset, entry + 12); offset += image.length;
});
await writeFile(path.join(root, "app", "favicon.ico"), Buffer.concat([header, ...images]));
const preview = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="440" viewBox="0 0 1000 440"><rect width="1000" height="440" rx="24" fill="#FAF8F3"/><svg x="100" y="100" width="690" height="179" viewBox="0 0 432 112">${logo.toString().replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")}</svg><path d="M120 334H880" stroke="#E4E3DB"/><text x="120" y="375" font-family="Segoe UI, sans-serif" font-size="15" letter-spacing="2" fill="#72766E">DRAFT STUDIO</text><svg x="776" y="345" width="40" height="40" viewBox="0 0 64 64">${favicon.toString().replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")}</svg><svg x="848" y="353" width="24" height="24" viewBox="0 0 64 64">${favicon.toString().replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")}</svg></svg>`);
await sharp(preview).png().toFile(path.join(directory, "preview.png"));
console.log("Brand assets generated: logo, symbol, SVG icon, 16/32/48 ICO, Apple touch icon and preview.");
