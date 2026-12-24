# Binary Beat — Free File Tools

A searchable dashboard with **14 free tools**, including a Container Load Pack for shipment photos, videos, invoices and weight tickets, on **Windows, Mac and the web**. Filter by file type, choose a tool, and process files locally.

Batch resize and compress videos, or prepare shipment evidence. The video tools preserve originals; Container Load Pack saves into a chosen output folder by default, with an explicit option to replace imported originals.

Web app: https://video-resizer-eta.vercel.app/

## Use the app

1. Choose a folder or select multiple videos.
2. Pick **1080p**, **720p**, **480p**, or original dimensions.
3. Pick Balanced (default), Fastest, Smallest file, or Higher quality. Optionally set start/end seconds or remove audio under **Trim & audio**.
4. Click **Optimize videos**.

The desktop app saves to a new, timestamped folder inside Videos, or inside your selected output directory. Subfolders are preserved. Outputs keep the source name as MP4 (`clip.mov` → `clip.mp4`); a name already used becomes `clip (2).mp4` instead of overwriting. Already generated `Video Resizer Output…` folders are excluded from scans.

The web app compresses files locally in your browser without uploading videos. Optional shipment Pro AI sends bounded photo/PDF previews to the server. Download individual results from the queue. Chrome and Edge also offer **Save automatically to folder**, which preserves the input hierarchy and avoids keeping every result in memory. Do not close the tab while processing or before saving downloads.

## Container Load Pack

Prepare a container's load documentation so one email carries all of it. The limit is the **total of all attachments in one email** (24 MB by default), not a per-file size:

1. Open **Container Load Pack** and import a WhatsApp **Export chat ZIP**, folder, or files. Preparation starts automatically (disable **Prepare automatically** to review first). Chat transcripts are read locally as data for shipment numbers, then omitted from the output.
2. **Free OCR is on by default.** Tesseract reads each photo on the device (no key, nothing uploaded) for the **container number** (ISO 6346 check digit verified), the **seal number**, and the **trailer or truck number** — a labelled plate or fleet number ("TRAILER NO", "TRUCK NO" on a weight ticket) or an ISO chassis ID (category Z). It also recognises weight tickets, invoices and shipping documents. The optional **vision model** (open-source CLIP, about 154 MB on first use) sorts loading photos by stage; optional **Cloud Pro AI** sends reduced previews to the configured server.
3. **Email subject and body.** From the invoice (and the weight ticket when the invoice has no weight) the app reads the **material**, **PO number**, **which container of the order** ("Container Ref.: 2ND"), the billed **quantity in MT** and the **forwarder name**, and writes the subject the way the team's own emails do, e.g. `Brass Honey, TLLU 2949292, PC-1276, 2ND CNTR`, plus a body with weight, seal and trailer. Both are editable and have **Copy subject** / **Copy body** buttons. Anything not found is left out, never guessed.
   The **Forwarder** you type is remembered per PO number on this device, so the next container of the same order fills it in. A warning appears when the invoice and the weight ticket disagree on the weight.
   **Group chats with several containers.** The exported transcript shows which messages each photo was sent with. Photos sent under (or above) a container number, or in the same sitting (no gap over four hours), take that container and its seal; a caption names its own photo. When the order is unclear the file is marked for review, never guessed. The name of the chat, phone counters such as `IMG-20261013-WA0001` and camera names are never read as document types, seals or invoice numbers. Photos are numbered in the order they were sent.
4. **Identical copies** (the same photo or video forwarded twice) are sent once and marked *Duplicate*.
5. **Every photo is kept and prepared.** There is no per-stage limit. If a container has **no seal photo**, a seal whose number could not be read, **no weight ticket**, or no container number, a warning lists what is missing. Warnings never block: the files that are there are still prepared for the email.
5. Container/seal numbers, document types, stages and inclusion remain editable. **Unreadable seal numbers never cause seal photos to be dropped.** A unique verified container can be shared within the same source import; conflicting numbers require review. Local ML uses conservative CLIP similarity thresholds for approximate stages, not calibrated probability or measured cargo volume. These estimates have not been validated on a representative shipment dataset; review them before replacing originals. OCR-only mode leaves stages for manual selection.
6. Selection, flat naming and compression run automatically. **The entire batch shares 24,000,000 bytes by default**, including every container and ZIP overhead. Small files keep their bytes; videos receive a larger compression budget. If any retained file fails, processing is cancelled, or the total cannot fit, the package is marked incomplete and combined export stays unavailable. The app never silently drops a video or splits the batch into extra emails.
7. **Choose output folder** selects the destination before import. Prepared files save there automatically when the batch fits the limit. You can also choose the destination afterward with **Save to chosen folder**. Files are flat, without CSVs or category subfolders, and originals are preserved by default. Output collisions are reported rather than overwriting existing files.
8. **Where to save → Replace files in the imported folder** explicitly selects in-place replacement. Only that option removes imported originals and excluded photos after successful preparation. It requires a writable source folder. Folder saving is available in the desktop app and browsers with File System Access support; other browsers can download the prepared ZIP.

### Invoice and packing-list names

Invoice references are extracted separately from container IDs, VAT registration numbers, dates and booking references. Local OCR reads image text; native PDF text and raster OCR cover the first three PDF pages. QR codes are decoded locally with jsQR; their contents are not logged, uploaded or opened. Pro AI also inspects document pages and receives only a QR-presence flag.

- Invoice: `Inv 000123.pdf`
- Invoice with a QR code: `VAT 000123.pdf`
- Packing list referencing that invoice: `Packing List Inv 000123.pdf`

Extensions follow the actual output format. Packing lists, weight tickets and shipping documents do not become VAT invoices merely because they have a QR code. Invoice numbers can be corrected in the table; missing/conflicting numbers get an explicit `Number unknown` name, never a guessed reference. Multiple documents with the same number receive collision suffixes. PDF analysis is limited to three pages; unreadable or later-page references require review.

Replacement stages every output and recovery copies of imported originals in a temporary `.binary-beat-recovery-*` folder. Only after all preparation and source-change checks pass does it remove originals and install outputs. It restores removed originals on a write failure; success removes temporary recovery data. A crash, lost permission or disk failure can leave recovery data behind: stop editing that folder and restore files from its `originals/` subtree to their matching paths before reimporting. `recovery.json` records source/output names. Do not delete recovery data until restoration is complete. This is a recoverable multi-file operation, not an atomic filesystem transaction. Avoid editing the folder concurrently. Replacing in place removes the extra download/save step; it does not shorten AI analysis or video encoding.

### Optional Cloud Pro AI

Copy `.env.example` to `.env.local` for local development. Set `AI_GATEWAY_API_KEY` and a long random `SHIPMENT_AI_ACCESS_TOKEN`; run `npm run dev`. The access token is the app's access code and stays only in page memory when entered. It is not a provider API key. Never prefix secrets with `VITE_` or commit them.

On Vercel, configure the access token as a server environment secret and enable AI Gateway credentials/credits (automatic OIDC can replace the API key), then deploy. The default model is `google/gemini-3.1-pro-preview`; override `SHIPMENT_AI_MODEL` with a Gateway model supporting vision and structured output. Configure Gateway spend limits and restrict access-code distribution. Model requests incur provider charges; a frontend build alone does not activate the service. When configuration or credits are missing, the app reports it and retains the import for retry instead of silently substituting fake AI results.

The API accepts only bounded JPEG previews, checks the access code, validates exact response coverage and classifications, and does not persist uploads. Provider processing follows your Gateway/provider account settings. Desktop calls the same service through its trusted main process; `BINARY_BEAT_AI_URL` can override the default HTTPS endpoint when launching Electron. ZIP videos are staged temporarily for native conversion and cleaned up afterward (1 GB per extracted video limit). No provider credentials are bundled in installers.

Shipping documents are named by detected type: `BOOKING_CONFIRMATION`, `CONTAINER_RELEASE_ORDER`, `CONTAINER_PLACEMENT_ORDER`, `TERMINAL_HANDLING`, `DELIVERY_ORDER`, `BILL_OF_LADING`, `EIR`, or `SHIPPING_INSTRUCTIONS`. You can change the type in the table.

Example of a flat output (after reviewing the suggested numbers and stages):

```
KMTU9344936_SEAL-SADMM2600430_LOADING_0PCT_01.jpg
KMTU9344936_SEAL-SADMM2600430_LOADING_25PCT_02.jpg
KMTU9344936_SEAL-SADMM2600430_LOADING_50PCT_03.jpg
KMTU9344936_SEAL-SADMM2600430_LOADING_75PCT_04.jpg
KMTU9344936_SEAL-SADMM2600430_LOADING_100PCT_05.jpg
KMTU9344936_SEAL-SADMM2600430_VIDEO_01.mp4
KMTU9344936_SEAL-SADMM2600430_SEAL_01.jpg
KMTU9344936_SEAL-SADMM2600430_WEIGHT_01.jpg
KMTU9344936_SEAL-SADMM2600430_TERMINAL_HANDLING_01.jpg
KMTU9344936_SEAL-SADMM2600430_CONTAINER_PLACEMENT_ORDER_02.jpg
```

Mail servers measure the encoded message and base64 inflates attachments by about 37%. **Leave room for encoding** reserves that overhead. OCR workers, language data and WASM are bundled with the app and loaded locally on demand; local mode does not use an external OCR service. Pro AI requires the server setup above.

| File type | When a file is over the limit |
| --- | --- |
| Photos (JPG, PNG, WebP, GIF, BMP, AVIF) | Lower quality step by step, then smaller dimensions. Transparent images become WebP. |
| Videos (MP4, MOV, MKV, AVI…) | MP4 (H.264/AAC) at a bitrate calculated from the duration, retried lower if needed. Desktop uses native FFmpeg (VideoToolbox on Mac). |
| PDF invoices and tickets | Lossless structural compression first; if still too large, pages are rendered at 110 → 60 DPI (text no longer selectable). |
| Word, Excel, PowerPoint, OpenDocument | Embedded pictures are reduced; text and layout are untouched. |

Files already within the limit are kept byte-for-byte. The container folder workflow replaces originals only when Replace files in the imported folder is explicitly selected; the default output-folder workflow preserves them. Compression is local; enabled Pro AI sends shipment previews for analysis.

## Desktop downloads (Windows and Mac)

Download from the website (the repository is private, so GitHub's own release links do not work for visitors):

- Windows installer: https://video-resizer-eta.vercel.app/api/download?file=windows
- Windows portable: https://video-resizer-eta.vercel.app/api/download?file=windows-portable
- Mac, Apple silicon (M1–M4): https://video-resizer-eta.vercel.app/api/download?file=mac-arm64
- Mac, Intel: https://video-resizer-eta.vercel.app/api/download?file=mac-x64

`/api/download` asks GitHub for a short-lived signed link to the newest release file and redirects to it. **One-time setup:** create a fine-grained GitHub token with read-only *Contents* access to this repository and add it in Vercel as the environment variable `GITHUB_RELEASES_TOKEN`, then redeploy.

Every successful main-branch build publishes a release with these stable file names. The builds are **unsigned**. Windows may show an unknown-publisher warning. On Mac the app is ad-hoc signed: the first time, right-click it and choose **Open** (or System Settings → Privacy & Security → Open Anyway). Automatic updates exist only for the Windows Setup EXE; Mac users download new versions from the website.

## Speed and quality

- Desktop uses native FFmpeg. It tries NVIDIA H.264 on Windows when present in the bundled encoder. If hardware fails, the file retries with CPU H.264.
- Balanced uses the `veryfast` CPU preset. The other profiles trade processing time for quality or file size. Hardware quality can differ from CPU output.
- The queue processes one file at a time to avoid exhausting memory and to keep the computer responsive.
- A minute count or percentage reduction cannot be guaranteed. Length, resolution, source codec, hardware, and settings determine the result. Already compressed files can become larger; the app reports actual input/output sizes.
- Resolution is a longest-edge cap: 1080p = 1920, 720p = 1280, and 480p ≈ 853 pixels, rounded to even dimensions. Portrait clips remain portrait. Smaller square-pixel videos are not enlarged. Non-square pixels are normalized to square pixels while preserving display aspect ratio as closely as even dimensions permit.
- Web uses the multi-threaded FFmpeg WASM engine (up to 4 cores, about 3× faster) on cross-origin-isolated pages and falls back to the single-thread engine automatically if a video fails. Its initial download is about 32 MB. Individual web inputs are limited to 1 GB, and lower limits can apply on memory-constrained devices. Large jobs belong in the desktop app.
- Output keeps the first video stream and first audio stream, if present. Subtitles, attachments, extra audio tracks and other data streams are not copied. This is for everyday videos, not archival preservation. HDR-to-SDR tone mapping is not included; use SDR source videos for predictable color.
- Cancellation preserves completed outputs and removes incomplete desktop outputs. Failed files are reported without stopping the rest of the batch. Click Optimize again to retry unfinished/failed files; completed files are skipped.

## Develop

Node.js 22.13+ and npm:

```sh
npm ci
npm run build
npm run desktop
```

For web development, run `npm run build` once to prepare the locally served video engine, then `npm run dev`. Production is the static `dist/` directory. Serve it over HTTPS; no backend, secrets, CDN runtime imports, or cross-origin isolation headers are required. WASM is split into sub-8-MB chunks at build time to fit static-host asset limits, then reconstructed locally in the browser.

```sh
npm test
npm run package
```

Package on the target operating system and CPU architecture. The workflow builds Windows x64, ensuring it receives the correct native FFmpeg binary. Outputs appear under `release/`. The app uses a sandboxed, context-isolated Electron renderer with a narrow IPC bridge; native conversion handles chosen files and temporarily staged ZIP video bytes through validated IPC.

## Verification

`npm test` uses the bundled native FFmpeg and real generated video fixtures to check recursive discovery, invalid media, collision-safe output, source preservation, cancellation, landscape/portrait resizing, and no upscaling. Windows packaging is checked by GitHub Actions. GUI behavior and GPU encoding require testing on the corresponding operating systems; a successful cross-platform source build alone does not prove those paths.

See [THIRD_PARTY.md](THIRD_PARTY.md) for FFmpeg and dependency notices.

## Vercel hosting

Import this repository into Vercel. The included `vercel.json` builds the Vite web app to `dist/`, skipping desktop binary downloads during installation. Video processing stays on the user’s device; no conversion server is required. Connect the repository in Vercel for automatic deployments after future pushes.

### Local installer fallback

If hosted Actions cannot run, prepare `release/win-unpacked` with electron-builder on a build machine, install NSIS 3, and run `node scripts/build-local-installer.mjs`. Set `NSIS_BINARY` and `NSISDIR` if NSIS is not installed globally. This produces an unsigned per-user Setup EXE with Start Menu shortcuts and an uninstaller; it removes only packaged files and leaves user-created videos intact.

## Weight ticket reading

The weight ticket gets a second, closer reading: it is straightened and cleaned like a scan, and its right-hand column (vehicle number, 1st / 2nd / net weight and the handwritten lines under them) is read again on its own.

- **The printed figures must add up.** Net = 2nd − 1st (less a printed deduction). A misread digit is outvoted by the readings that agree, so the printed net is reliable.
- **Handwritten totals are cross-checked.** "(−) 24 kg = 22966" (bags deducted) or "(+) 200 = 24660" (a truck head added) is taken as the load's weight when the total and the amount beside it agree with the printed net. When the writing can't be confirmed, the printed net is kept and the checklist asks you to check the ticket. It doesn't guess.
- **Truck-head tickets** (a few hundred kg, the truck head weighed on its own) are never used as the load's weight.
- **Container number** on the "VECHILE NO." line is read from a close crop of that line; one character hidden by the box's border is recovered from the check digit.

Measured on 54 real tickets (49 used for tuning, 5 held back): the printed net was read correctly on all 54 and the final weight on 48. The other 6 were flagged for a check, so no wrong weight went through without a warning.

## Scan document (phone photo → PDF scan)

Photos of weight tickets, invoices or any sheet of paper become clean scans, like a scanner app: the sheet's four corners are found and the page is straightened, uneven light and colour casts are removed so the paper is white and the ink dark, and each photo becomes a one-page A4 PDF. In Container Load Pack, **Scan document photos** (on by default) does this to weight-ticket and invoice photos before they are packed. Everything runs on the device.

## Image and PDF tools

Binary Beat is free for everyone. Donations are not enabled yet. Use the tool cards to choose video resize, batch image resize (JPG/PNG/WebP), PDF merge, split or compression. All processing stays on your device, in the web and Windows apps.

PDF merge respects the displayed file order. Split accepts ranges such as `1-3,5;6-8`; blank ranges create one file per page. Quality-preserving PDF compression optimizes structure without downsampling images. Smaller-file mode renders pages as JPEGs (up to 100 DPI / 2400 pixels), losing selectable text, links, forms and signatures. It keeps the original if compression makes it larger. Merge/split are intended for ordinary documents; forms and bookmarks may not survive page copying. Password-protected files must be unlocked first. Image exports remove metadata and preserve aspect ratio without upscaling.

## Automatic Windows updates

Install the latest Setup EXE once to enable updates; older builds and portable EXEs cannot update themselves. Installed builds check GitHub Releases on launch and every four hours, download newer stable versions in the background, and install on normal app exit. They never force a restart. Use the **Updates** menu to see progress or check manually. Save image/PDF downloads before closing. Offline checks fail quietly and can be retried later.

CI stamps each Windows build with a strictly increasing `1.2.<run number × 100 + attempt>` version and publishes the Setup EXE, `latest.yml`, and blockmap together. Keep the app ID and GitHub update feed unchanged. This project is currently unsigned; signing certificates should be configured for trusted publisher verification.

## New dashboard and tools

- **Video:** compress, resize, trim, and mute. The four entry points choose useful starting settings for the same batch engine. Change resolution, quality, audio, and trim settings before processing. Trim and mute re-encode to MP4; they are not lossless stream-copy operations. Completed videos are retained and skipped by later runs; clear/reselect inputs to process them again with different settings.
- **Images:** resize, compress, convert JPG/PNG/WebP, or combine images into a PDF. Compression and conversion preserve pixel dimensions. Compression retains the original if the encoded result is larger. JPG fills transparency with white.
- **PDFs:** merge, split/extract, compress, rotate all or selected pages, and images-to-PDF. Rotation supports 90°, 180°, and 270° clockwise. Images can use A4 pages or pages matching image dimensions.
- **Batch controls:** drag/drop files, move items up/down, remove individual inputs, and download individual outputs or all results as a ZIP. ZIP creation is limited to 500 MB of combined output; larger results can be saved individually. Image/PDF batches allow up to 100 files, 200 MB per input, and 500 MB total input.
- **Navigation:** search by tool or keyword, filter Video/Image/PDF, and open browser links such as `#video-trim` or `#rotate`. Desktop navigation keeps the URL unchanged to preserve the trusted IPC boundary. Tool switching is blocked during processing.

## Performance changes

The dashboard loads only the interface. Video controls, image tools, PDF libraries, the PDF renderer, ZIP helper, and FFmpeg engine are loaded only when required. FFmpeg's initial download remains about 32 MB; it is not part of the homepage download. Browser video progress updates are throttled to keep long queues responsive. Cancelling during engine loading aborts downloads and terminates the worker; failed workers are cleaned up before retrying.

The Fastest profile uses the CPU/WASM `ultrafast` preset, trading file size for encoding speed. Trim seeks before decoding the input so discarded footage is skipped. Desktop encoder discovery is cached per binary; after hardware encoding fails, remaining files in that batch use CPU encoding. Folder auto-save chooses unique names when two inputs share a filename. Speed and output size still depend on the source and device; no fixed speed-up is promised.
