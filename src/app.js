import './style.css';
import { hydrateIcons } from './icons.js';
const $ = id => document.getElementById(id);
const tools = [
  { id: 'container', name: 'Container Load Pack', category: 'logistics', description: 'Fit a container\u2019s load photos, videos, invoices and weight tickets into one 24 MB email, named and grouped.' },
  { id: 'video-compress', name: 'Compress video', category: 'video', description: 'Reduce file size with a balanced H.264 profile.' },
  { id: 'video', name: 'Resize video', category: 'video', description: 'Scale to 1080p, 720p or 480p while keeping proportions.' },
  { id: 'video-trim', name: 'Trim video', category: 'video', description: 'Cut clips to a start and end time.' },
  { id: 'video-mute', name: 'Remove audio', category: 'video', description: 'Strip the audio track from videos.' },
  { id: 'image', name: 'Resize image', category: 'image', description: 'Fit images within maximum dimensions.' },
  { id: 'image-compress', name: 'Compress image', category: 'image', description: 'Reduce JPG and WebP file size at the same dimensions.' },
  { id: 'image-convert', name: 'Convert image', category: 'image', description: 'Convert between JPG, PNG and WebP.' },
  { id: 'merge', name: 'Merge PDF', category: 'pdf', description: 'Combine several PDFs into one document.' },
  { id: 'compress', name: 'Compress PDF', category: 'pdf', description: 'Lossless or image-based PDF compression.' },
  { id: 'split', name: 'Split PDF', category: 'pdf', description: 'Extract page ranges or split every page.' },
  { id: 'rotate', name: 'Rotate PDF', category: 'pdf', description: 'Rotate all or selected pages.' },
  { id: 'image-scan', name: 'Scan document', category: 'pdf', description: 'Turn phone photos of weight tickets and invoices into clean PDF scans.' },
  { id: 'images-pdf', name: 'Images to PDF', category: 'pdf', description: 'Create one PDF from a set of images.' }
];
const CATEGORY_TITLES = { all: 'Other tools', logistics: 'Container pack', video: 'Video tools', image: 'Image tools', pdf: 'PDF tools' };
let category = 'all', activeTool, videoModule, toolkitModule, containerModule, navigationEpoch = 0;
const running = new Set();
const flash = message => { $('app-notice').textContent = message; $('app-notice').hidden = false; };
for (const kind of ['video', 'tool', 'container']) window.addEventListener(`${kind}-busy`, e => { if (e.detail) running.add(kind); else running.delete(kind); });
function renderTools() {
  const query = $('tool-search').value.trim().toLowerCase();
  // The container tool opens the page; it joins the list only when asked for.
  const filtered = tools.filter(t => (category === 'all' ? t.category !== 'logistics' || query : t.category === category) && `${t.name} ${t.description} ${t.category}`.toLowerCase().includes(query));
  const groups = [...new Set(filtered.map(t => t.category))].map(id => {
    const group = document.createElement('section'); group.className = 'tool-group';
    const heading = document.createElement('h3'); heading.textContent = { logistics: 'Container', video: 'Video', image: 'Image', pdf: 'PDF' }[id];
    group.append(heading, ...filtered.filter(t => t.category === id).map(t => {
      const button = document.createElement('button'); button.className = 'tool-row'; button.dataset.tool = t.id;
      const name = document.createElement('strong'), text = document.createElement('span');
      name.textContent = t.name; text.textContent = t.description; button.append(name, text);
      button.onclick = () => navigate(t.id); return button;
    }));
    return group;
  });
  $('tool-grid').replaceChildren(...groups);
  $('no-tools').hidden = filtered.length > 0;
  $('directory-title').textContent = query ? 'Matching tools' : CATEGORY_TITLES[category];
  $('tool-match-count').textContent = `${filtered.length} ${filtered.length === 1 ? 'tool' : 'tools'}`;
  markNav();
}
// The tool that is open decides the highlighted tab; on the home page, the chosen filter does.
function markNav() {
  const current = activeTool?.category || category;
  document.querySelectorAll('[data-category]').forEach(el => { el.classList.toggle('active', el.dataset.category === current); el.toggleAttribute('aria-current', el.dataset.category === current); });
}
function setAddress(id) { if (!window.desktop) history.replaceState(null, '', id ? `#${id}` : location.pathname + location.search); }
async function navigate(id, { address = true } = {}) {
  if (running.size) { flash('Your files are processing. Finish or cancel this batch before switching tools.'); if (!window.desktop) setAddress(activeTool?.id); return; }
  const token = ++navigationEpoch;
  const selected = tools.find(t => t.id === id);
  $('app-notice').hidden = true;
  if (!selected) { document.title = 'Binary Beat — container files, ready to email'; activeTool = undefined; renderTools(); $('home-panel').hidden = false; $('workspace-panel').hidden = true; if (address) setAddress(); window.scrollTo({ top: 0, behavior: 'instant' }); return; }
  try {
    const video = selected.category === 'video', fit = selected.category === 'logistics';
    if (video) videoModule = await (videoModule || import('./main.js'));
    else if (fit) containerModule = await (containerModule || import('./container.js'));
    else toolkitModule = await (toolkitModule || import('./toolkit.js'));
    if (token !== navigationEpoch) return;
    if (video) { if (videoModule.activateVideoTool(selected.id) === false) return; }
    else if (fit) containerModule.activateContainerTool();
    else if (toolkitModule.activateTool(selected.id) === false) return;
    activeTool = selected; markNav();
    $('home-panel').hidden = true; $('workspace-panel').hidden = false;
    $('video-panel').hidden = !video; $('tools-panel').hidden = video || fit; $('container-panel').hidden = !fit;
    $('workspace-title').textContent = selected.name; $('workspace-description').textContent = selected.description;
    document.title = `${selected.name} — Binary Beat`;
    if (address) setAddress(selected.id);
    window.scrollTo({ top: 0, behavior: 'instant' });
    $('workspace-title').setAttribute('tabindex', '-1'); $('workspace-title').focus({ preventScroll: true });
  } catch (error) { flash(`Could not open this tool. Please refresh and try again. ${error.message}`); }
}
document.querySelectorAll('[data-home]').forEach(el => el.addEventListener('click', e => { e.preventDefault(); navigate(); }));
document.querySelectorAll('[data-category]').forEach(el => el.onclick = () => { if (running.size) { flash('Finish or cancel the current batch before switching tools.'); return; } category = el.dataset.category; $('tool-search').value = ''; navigate(); renderTools(); });
$('tool-search').oninput = renderTools;
document.querySelectorAll('[data-open-tool]').forEach(el => el.addEventListener('click', () => navigate(el.dataset.openTool)));
$('reset-search').onclick = () => { category = 'all'; $('tool-search').value = ''; renderTools(); };
document.addEventListener('keydown', e => { if (e.key === '/' && !$('home-panel').hidden && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) { e.preventDefault(); $('tool-search').focus(); } });
window.addEventListener('hashchange', () => { if (!window.desktop) navigate(location.hash.slice(1), { address: false }); });
// Desktop apps exist for Windows and Mac; offer the one for this computer first.
const os = /Mac/i.test(navigator.platform || navigator.userAgent) ? 'mac' : /Win/i.test(navigator.platform || navigator.userAgent) ? 'windows' : '';
if (!window.desktop) {
  if (os === 'mac') $('download-windows').href = '/api/download?file=mac-arm64';
  if (!os) $('download-windows').hidden = true;
  // Show only this computer's downloads; on other systems show all of them.
  if (os) document.querySelectorAll('.desktop-downloads [data-os]').forEach(link => { link.hidden = link.dataset.os !== os; });
}
if (window.desktop) { $('download-windows').hidden = true; $('mode').textContent = 'Desktop edition'; document.querySelector('.desktop-banner').hidden = true; }
document.querySelector('.skip-link').addEventListener('click', e => { e.preventDefault(); $('main-content').setAttribute('tabindex', '-1'); $('main-content').focus(); });
hydrateIcons(); renderTools();
if (!window.desktop && location.hash) navigate(location.hash.slice(1), { address: false });
