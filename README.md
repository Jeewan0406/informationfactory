# Jeewan Information Factory

A private, encrypted, Word-style notes workspace that runs in your browser and is hosted on GitHub Pages.

- **Word-style editor:** headings, fonts, font sizes (in points), text colour, highlight colour, bold, italic, underline, strikethrough, subscript, superscript, alignment, line spacing, bulleted, numbered and check lists, quotes, code, tables (with cell colours, merging and resizing), pictures (paste, drop or insert, with resizing), links.
- **Smart web paste:** pasting from a website keeps the formatting, removes scripts, frames, forms, event handlers and tracking codes from links, and offers to save the page address as the note's source.
- **Organisation:** nested folders, tags, favourites, pinned notes, trash, drag notes onto folders, instant search (titles, tags, previews and full text), sorting.
- **Export and backup:** one note as Word (.docx), PDF (print), Markdown or HTML. All notes as an HTML or Markdown .zip. A full **encrypted** backup .zip, and restore from it. Import .txt, .md and .html files.
- **Sync:** encrypted notes are saved to your own **private** GitHub repository, so they are backed up with full history and appear on every device.

## How your notes are protected

| Layer | What it does |
| --- | --- |
| AES-256-GCM encryption | Every note, title, folder name and tag is encrypted in the browser before it is stored on the device or sent to GitHub. GitHub only receives scrambled data. |
| Argon2id key derivation | The key is made from your passphrase with Argon2id (64 MiB memory, 3 passes), which makes guessing passphrases slow and costly. |
| Key wrapping | A random 256-bit data key encrypts the notes. Your passphrase only unlocks that key, so changing the passphrase is instant. |
| Bound ciphertexts | Each encrypted file is tied to its purpose and name, so files cannot be swapped without detection. |
| Strict Content Security Policy | Only this site's own code can run. No outside scripts, fonts, analytics or trackers. Data can only be sent to `api.github.com`. |
| Cleaning of pasted content | DOMPurify plus the editor's own allow-list remove anything that is not plain formatting. |
| Anti-crawler signals | `robots.txt` and `noai` meta tags ask AI crawlers and search engines not to collect the site. They are requests, not locks: the encryption is the real protection. |
| Stay logged in (your devices) | After you log in once, the browser keeps the key in a form this site can use but no code can copy out, so your own devices open straight into your notes. **Log out** makes the device forget it. |
| Log-in screen (everyone else) | Any other browser sees only a log-in screen. On `<name>.github.io` the notes must come from that same GitHub account, so a visitor cannot use the site with their own account. |
| Sign-in code | Settings → Security shows a QR code and link for a new device. It carries the GitHub details encrypted with your key, so it only works together with your passphrase. |
| Auto-lock | Only when "Stay logged in" is off: the notes lock after a period without activity (default 15 minutes). |
| One tab at a time | Prevents two tabs from overwriting each other. |

**About "quantum-proof":** no system is proven safe against future quantum computers. AES-256 is a symmetric cipher with a 256-bit key, which is the kind of encryption generally treated as resistant to quantum attacks. The vault uses no public-key cryptography for your notes, which is the part quantum computers are expected to break. The HTTPS connection to GitHub is controlled by GitHub and your browser, not by this site.

**What this cannot protect against:** a weak or reused passphrase, malware or a malicious browser extension on your device, someone using a device where you stay logged in, or loss of the passphrase (there is no recovery). If you lose a device, delete its GitHub access key on github.com so it can no longer download new notes. Other websites you publish at the same `<name>.github.io` address share this site's browser storage, so only publish code you trust there.

## Set it up (about 10 minutes)

You need two GitHub repositories:

1. **The website repository** (this code), for example `jeewan-information-factory`. On a free GitHub plan it must be public for GitHub Pages to serve it. That is safe: it contains only code, no notes.
2. **The vault repository**, for example `jif-vault`. Create it as **Private** and leave it empty. Your encrypted notes go here.

### Turn on GitHub Pages for the website

1. Publish the built site to the `gh-pages` branch: `npm run deploy` (this builds the site and pushes the finished files).
2. In the repository, open **Settings → Pages**. Under **Build and deployment → Source** choose **Deploy from a branch**, then pick **gh-pages** and **/ (root)**, and save.
3. After a minute or two the site is at `https://<your-username>.github.io/<repository-name>/`. Run `npm run deploy` again after any code change.

### Create an access token for the vault

1. On GitHub open **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Repository access: **Only select repositories** → choose your vault repository only.
3. Permissions: **Contents → Read and write**. Nothing else.
4. Choose an expiry date and remember to renew the token before it ends.

### First use

1. Open the site. Paste your GitHub access key, choose a passphrase and press **Log in**.
2. The first time, the repository is empty, so the site asks for the passphrase again and creates your library.
3. Leave **Stay logged in on this device** ticked on your own devices. From then on the site opens straight into your notes.

**A new phone or computer:** on a device you already use, open **Settings → Security → Show sign-in code**. Scan the code with the new device (or open the link there) and enter your passphrase. You can also log in with an access key and your passphrase.

## Limits

- Note content is downloaded to a device when you first open the note (or all at once from **Settings → GitHub sync → Download all notes**). Titles, tags and previews of every note are always searchable. Full-text search covers notes stored on that device.
- GitHub limits repository size and API requests (an authenticated user gets a fixed number of API requests per hour). Each sync uses about 7 requests, whatever the number of changed notes. Very large vaults (hundreds of thousands of notes with pictures) may reach GitHub's repository size limits.
- Pictures are stored inside notes, compressed to at most 1600 pixels on the long side.

## Develop

```bash
npm install
npm run dev      # local development server
npm run build    # production build in dist/
```

Automated browser tests (use a fake GitHub server, never the real one):

```bash
node tests/mock-github.mjs &
JIF_MOCK_API=http://127.0.0.1:4600 npx vite preview --port 4173 &
node tests/e2e-1.mjs && node tests/e2e-2.mjs && node tests/scale.mjs
```

Built with TipTap and ProseMirror (editor), DOMPurify, hash-wasm (Argon2id), docx, fflate and marked.
