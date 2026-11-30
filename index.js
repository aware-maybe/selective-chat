// Selective Chat Export for SillyTavern
// Opens a picker listing every message in the current chat, lets you choose which
// ones to keep, and downloads them as a plain .txt file.

const MODULE_NAME = 'selective_chat_export';

const defaultSettings = {
    includeNames: true,
    includeTimestamps: false,
    includeNumbers: false,
    stripHtml: true,
    hideSystem: true,
    includeScSummary: false,
    separator: 'blank', // 'blank' | 'line' | 'none'
};

function ctx() {
    return SillyTavern.getContext();
}

function getSettings() {
    const { extensionSettings } = ctx();
    if (!extensionSettings[MODULE_NAME]) {
        extensionSettings[MODULE_NAME] = structuredClone(defaultSettings);
    }
    for (const key of Object.keys(defaultSettings)) {
        if (extensionSettings[MODULE_NAME][key] === undefined) {
            extensionSettings[MODULE_NAME][key] = defaultSettings[key];
        }
    }
    return extensionSettings[MODULE_NAME];
}

function saveSettings() {
    ctx().saveSettingsDebounced();
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function stripHtml(text) {
    // Turn <br> and block closers into line breaks, then drop remaining tags.
    let out = String(text ?? '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
        .replace(/<[^>]+>/g, '');
    const ta = document.createElement('textarea');
    ta.innerHTML = out; // decodes &amp; etc.
    return ta.value.replace(/\n{3,}/g, '\n\n').trim();
}

// ─── Message classification ──────────────────────────────────────────
// SillyTavern's /hide (used by you AND by Summaryception) works by setting
// is_system = true on an ordinary message. So is_system alone does NOT mean
// "system message". We split messages into:
//   • ghosted  – hidden by Summaryception (extra.sc_ghosted === true)
//   • hidden   – hidden by you with /hide or the eye icon
//   • system   – genuine SillyTavern system notices (help text, errors, etc.)
//   • normal   – everything else
// This extension never changes any of these flags; it only reads them.

const ST_SYSTEM_NAME = 'SillyTavern System';

function isSummaryceptionGhost(msg) {
    return msg?.extra?.sc_ghosted === true;
}

function isRealSystemMessage(msg) {
    if (!msg || isSummaryceptionGhost(msg)) return false;
    if (!msg.is_system) return false;
    if (msg.name === ST_SYSTEM_NAME) return true;
    // ST's built-in system notices carry an extra.type (help, generic, etc.).
    // Narrator (/sys) messages also use extra.type, but those are story content.
    const type = msg.extra?.type;
    return Boolean(type) && type !== 'narrator';
}

function isUserHidden(msg) {
    return Boolean(msg?.is_system || msg?.is_hidden) && !isSummaryceptionGhost(msg) && !isRealSystemMessage(msg);
}

// Kept for the "hide system messages" option: only real system notices.
function isSystemMessage(msg) {
    return isRealSystemMessage(msg);
}

// ─── Summaryception summary (read-only) ──────────────────────────────
// Summaryception stores snippets in chatMetadata.summaryception.layers.
// Order matches its own injection: deepest (oldest, most compressed) layer
// first, layer 0 (most recent detail) last.
function getSummaryceptionSnippets() {
    try {
        const store = ctx().chatMetadata?.summaryception;
        const layers = Array.isArray(store?.layers) ? store.layers : [];
        const snippets = [];
        for (let i = layers.length - 1; i >= 0; i--) {
            const layer = layers[i];
            if (!Array.isArray(layer)) continue;
            for (const sn of layer) {
                const text = typeof sn === 'string' ? sn : sn?.text;
                if (text && String(text).trim()) snippets.push(String(text).trim());
            }
        }
        return snippets;
    } catch {
        return [];
    }
}

function buildSummaryceptionBlock() {
    const snippets = getSummaryceptionSnippets();
    if (!snippets.length) return '';
    return '=== Story summary (Summaryception) ===\n'
        + snippets.map((t, i) => `${i + 1}. ${t}`).join('\n')
        + '\n=== End of summary ===\n\n';
}

function getChatTitle() {
    const c = ctx();
    try {
        if (c.groupId) {
            const group = c.groups?.find(g => g.id === c.groupId);
            if (group?.name) return group.name;
        }
        if (c.characterId !== undefined && c.characters?.[c.characterId]?.name) {
            return c.characters[c.characterId].name;
        }
    } catch { /* ignore */ }
    return 'chat';
}

function safeFilename(name) {
    return String(name).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'chat';
}

function defaultFilename() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
    return `${safeFilename(getChatTitle())}_${stamp}`;
}

function formatMessage(msg, index, settings) {
    let body = settings.stripHtml ? stripHtml(msg.mes) : String(msg.mes ?? '');
    const prefixParts = [];
    if (settings.includeNumbers) prefixParts.push(`#${index}`);
    if (settings.includeTimestamps && msg.send_date) prefixParts.push(`[${msg.send_date}]`);
    let header = prefixParts.join(' ');

    if (settings.includeNames) {
        const name = msg.name || (msg.is_user ? 'User' : 'Character');
        return header ? `${header} ${name}: ${body}` : `${name}: ${body}`;
    }
    return header ? `${header}\n${body}` : body;
}

function buildText(indices, settings) {
    const { chat } = ctx();
    const sep = settings.separator === 'line'
        ? '\n\n----------\n\n'
        : settings.separator === 'none' ? '\n' : '\n\n';
    const header = settings.includeScSummary ? buildSummaryceptionBlock() : '';
    return header + indices.map(i => formatMessage(chat[i], i, settings)).join(sep) + '\n';
}

function downloadText(text, filename) {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.txt') ? filename : `${filename}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildPickerElement(settings) {
    const { chat } = ctx();
    const root = document.createElement('div');
    root.className = 'sce-root';

    root.innerHTML = `
        <h3 class="sce-title">Export messages to .txt</h3>
        <div class="sce-toolbar">
            <button type="button" class="menu_button sce-all">Select all</button>
            <button type="button" class="menu_button sce-none">Select none</button>
            <button type="button" class="menu_button sce-invert">Invert</button>
            <button type="button" class="menu_button sce-range-mode" title="Tap two messages to tick everything between them">Range</button>
            <button type="button" class="menu_button sce-user">Only user</button>
            <button type="button" class="menu_button sce-char">Only character</button>
        </div>
        <div class="sce-toolbar sce-sc-tools">
            <button type="button" class="menu_button sce-sc-only" title="Tick only the messages Summaryception has summarized and hidden">Only summarized</button>
            <button type="button" class="menu_button sce-sc-skip" title="Untick every message Summaryception has summarized and hidden">Skip summarized</button>
            <button type="button" class="menu_button sce-hidden-skip" title="Untick messages you hid yourself">Skip my hidden</button>
        </div>
        <div class="sce-toolbar sce-range">
            <label>From # <input type="number" class="text_pole sce-from" min="0" value="0"></label>
            <label>To # <input type="number" class="text_pole sce-to" min="0" value="${Math.max(chat.length - 1, 0)}"></label>
            <button type="button" class="menu_button sce-range-add">Select range</button>
            <button type="button" class="menu_button sce-range-only">Only this range</button>
        </div>
        <div class="sce-toolbar">
            <input type="search" class="text_pole sce-search" placeholder="Filter list by text or name...">
        </div>
        <div class="sce-options">
            <label class="checkbox_label"><input type="checkbox" class="sce-opt" data-key="includeNames"> Speaker names</label>
            <label class="checkbox_label"><input type="checkbox" class="sce-opt" data-key="includeTimestamps"> Timestamps</label>
            <label class="checkbox_label"><input type="checkbox" class="sce-opt" data-key="includeNumbers"> Message numbers</label>
            <label class="checkbox_label"><input type="checkbox" class="sce-opt" data-key="stripHtml"> Strip HTML tags</label>
            <label class="checkbox_label"><input type="checkbox" class="sce-opt" data-key="hideSystem"> Hide SillyTavern system notices</label>
            <label class="checkbox_label sce-sc-summary-opt"><input type="checkbox" class="sce-opt" data-key="includeScSummary"> Put Summaryception summary at top</label>
            <label>Between messages
                <select class="text_pole sce-sep">
                    <option value="blank">Blank line</option>
                    <option value="line">Divider line</option>
                    <option value="none">Nothing</option>
                </select>
            </label>
        </div>
        <div class="sce-count"></div>
        <div class="sce-range-status"></div>
        <div class="sce-list"></div>
        <div class="sce-hint">Tip: press Range, then tap two messages to tick everything in between. On a keyboard, Shift+click works too.</div>
        <div class="sce-filename-row">
            <label>File name <input type="text" class="text_pole sce-filename" value="${escapeHtml(defaultFilename())}"></label>
            <button type="button" class="menu_button sce-copy" title="Copy selected text to clipboard">Copy instead</button>
        </div>
    `;

    const list = root.querySelector('.sce-list');
    const selected = new Set();
    chat.forEach((msg, i) => {
        if (!isSystemMessage(msg)) selected.add(i);
    });

    let lastClicked = null;

    function visibleRows() {
        return [...list.querySelectorAll('.sce-row')].filter(r => r.style.display !== 'none');
    }

    function renderList() {
        list.innerHTML = '';
        chat.forEach((msg, i) => {
            if (settings.hideSystem && isSystemMessage(msg)) return;
            const row = document.createElement('label');
            row.className = 'sce-row' + (msg.is_user ? ' sce-is-user' : ' sce-is-char')
                + (isSystemMessage(msg) ? ' sce-is-system' : '')
                + (isSummaryceptionGhost(msg) ? ' sce-is-ghost' : '')
                + (isUserHidden(msg) ? ' sce-is-hidden' : '');
            row.dataset.index = String(i);
            const preview = stripHtml(msg.mes).replace(/\s+/g, ' ').slice(0, 220);
            let badge = '';
            if (isSummaryceptionGhost(msg)) badge = '<span class="sce-badge sce-badge-ghost" title="Hidden from the AI by Summaryception — still exported normally">summarized</span>';
            else if (isUserHidden(msg)) badge = '<span class="sce-badge sce-badge-hidden" title="You hid this message — still exported normally">hidden</span>';
            else if (isSystemMessage(msg)) badge = '<span class="sce-badge">system</span>';
            row.innerHTML = `
                <input type="checkbox" class="sce-check" ${selected.has(i) ? 'checked' : ''}>
                <span class="sce-num">#${i}</span>
                <span class="sce-body">
                    <span class="sce-name">${escapeHtml(msg.name || (msg.is_user ? 'User' : 'Character'))} ${badge}</span>
                    <span class="sce-preview">${escapeHtml(preview)}${(msg.mes || '').length > 220 ? '…' : ''}</span>
                </span>`;
            list.appendChild(row);
        });
        applySearch();
        updateCount();
    }

    function syncChecks() {
        list.querySelectorAll('.sce-row').forEach(row => {
            row.querySelector('.sce-check').checked = selected.has(Number(row.dataset.index));
        });
        updateCount();
    }

    function updateCount() {
        const effective = [...selected].filter(i => !(settings.hideSystem && isSystemMessage(chat[i])));
        const ghosts = effective.filter(i => isSummaryceptionGhost(chat[i])).length;
        root.querySelector('.sce-count').textContent = `${effective.length} of ${chat.length} messages selected`
            + (ghosts ? ` (${ghosts} summarized by Summaryception)` : '');
    }

    function applySearch() {
        const q = root.querySelector('.sce-search').value.trim().toLowerCase();
        list.querySelectorAll('.sce-row').forEach(row => {
            const msg = chat[Number(row.dataset.index)];
            const hay = `${msg.name || ''} ${msg.mes || ''}`.toLowerCase();
            row.style.display = !q || hay.includes(q) ? '' : 'none';
        });
    }

    // ── Range mode: tap a start message, then an end message ──
    // Whatever the first tap does (tick or untick) is applied to every
    // message between the two taps, inclusive.
    let rangeMode = false;
    let rangeAnchor = null;      // index of the first tapped message
    let rangeAnchorState = true; // tick (true) or untick (false)
    const rangeBtn = root.querySelector('.sce-range-mode');
    const rangeStatus = root.querySelector('.sce-range-status');

    function applyRange(fromIdx, toIdx, state) {
        const rows = visibleRows().map(r => Number(r.dataset.index));
        const a = rows.indexOf(fromIdx);
        const b = rows.indexOf(toIdx);
        if (a === -1 || b === -1) return 0;
        const [lo, hi] = a < b ? [a, b] : [b, a];
        for (let k = lo; k <= hi; k++) {
            state ? selected.add(rows[k]) : selected.delete(rows[k]);
        }
        syncChecks();
        return hi - lo + 1;
    }

    function clearAnchor() {
        rangeAnchor = null;
        list.querySelectorAll('.sce-anchor').forEach(r => r.classList.remove('sce-anchor'));
    }

    function updateRangeUi() {
        rangeBtn.classList.toggle('sce-active', rangeMode);
        rangeBtn.textContent = rangeMode ? 'Range: ON' : 'Range';
        if (!rangeMode) {
            rangeStatus.textContent = '';
        } else if (rangeAnchor === null) {
            rangeStatus.textContent = 'Tap the first message of the range.';
        } else {
            rangeStatus.textContent = `Start: #${rangeAnchor}. Now tap the last message to ${rangeAnchorState ? 'tick' : 'untick'} everything in between (tap #${rangeAnchor} again to cancel).`;
        }
    }

    rangeBtn.addEventListener('click', () => {
        rangeMode = !rangeMode;
        clearAnchor();
        updateRangeUi();
    });

    list.addEventListener('click', (e) => {
        const check = e.target.closest('.sce-check');
        if (!check) return;
        const row = check.closest('.sce-row');
        const idx = Number(row.dataset.index);
        const state = check.checked;

        if (rangeMode) {
            if (rangeAnchor === null) {
                // First tap: set the start of the range.
                rangeAnchor = idx;
                rangeAnchorState = state;
                state ? selected.add(idx) : selected.delete(idx);
                row.classList.add('sce-anchor');
                updateCount();
            } else if (rangeAnchor === idx) {
                // Tapped the start again: cancel, restoring the box to how it
                // was before the first tap.
                rangeAnchorState ? selected.delete(idx) : selected.add(idx);
                syncChecks();
                clearAnchor();
            } else {
                // Second tap: fill in everything between.
                const count = applyRange(rangeAnchor, idx, rangeAnchorState);
                const lo = Math.min(rangeAnchor, idx), hi = Math.max(rangeAnchor, idx);
                toastr.info(`${rangeAnchorState ? 'Ticked' : 'Unticked'} ${count} messages (#${lo}–#${hi}).`);
                clearAnchor();
            }
            updateRangeUi();
            lastClicked = idx;
            return;
        }

        if (e.shiftKey && lastClicked !== null) {
            applyRange(lastClicked, idx, state);
        } else {
            state ? selected.add(idx) : selected.delete(idx);
            updateCount();
        }
        lastClicked = idx;
    });

    // Bulk actions apply only to rows currently visible (respecting search filter).
    const visibleIdx = () => visibleRows().map(r => Number(r.dataset.index));
    root.querySelector('.sce-all').addEventListener('click', () => { visibleIdx().forEach(i => selected.add(i)); syncChecks(); });
    root.querySelector('.sce-none').addEventListener('click', () => { visibleIdx().forEach(i => selected.delete(i)); syncChecks(); });
    root.querySelector('.sce-invert').addEventListener('click', () => {
        visibleIdx().forEach(i => selected.has(i) ? selected.delete(i) : selected.add(i));
        syncChecks();
    });
    root.querySelector('.sce-user').addEventListener('click', () => {
        visibleIdx().forEach(i => chat[i].is_user ? selected.add(i) : selected.delete(i));
        syncChecks();
    });
    root.querySelector('.sce-char').addEventListener('click', () => {
        visibleIdx().forEach(i => !chat[i].is_user ? selected.add(i) : selected.delete(i));
        syncChecks();
    });

    const readRange = () => {
        let from = Number(root.querySelector('.sce-from').value);
        let to = Number(root.querySelector('.sce-to').value);
        if (Number.isNaN(from)) from = 0;
        if (Number.isNaN(to)) to = chat.length - 1;
        if (from > to) [from, to] = [to, from];
        return [Math.max(0, from), Math.min(chat.length - 1, to)];
    };
    root.querySelector('.sce-range-add').addEventListener('click', () => {
        const [from, to] = readRange();
        for (let i = from; i <= to; i++) selected.add(i);
        syncChecks();
    });
    root.querySelector('.sce-range-only').addEventListener('click', () => {
        const [from, to] = readRange();
        selected.clear();
        for (let i = from; i <= to; i++) selected.add(i);
        syncChecks();
    });

    root.querySelector('.sce-sc-only').addEventListener('click', () => {
        visibleIdx().forEach(i => isSummaryceptionGhost(chat[i]) ? selected.add(i) : selected.delete(i));
        syncChecks();
    });
    root.querySelector('.sce-sc-skip').addEventListener('click', () => {
        visibleIdx().forEach(i => { if (isSummaryceptionGhost(chat[i])) selected.delete(i); });
        syncChecks();
    });
    root.querySelector('.sce-hidden-skip').addEventListener('click', () => {
        visibleIdx().forEach(i => { if (isUserHidden(chat[i])) selected.delete(i); });
        syncChecks();
    });

    // Only show Summaryception controls when this chat actually uses it.
    const hasGhosts = chat.some(isSummaryceptionGhost);
    const hasHidden = chat.some(isUserHidden);
    const hasSummary = getSummaryceptionSnippets().length > 0;
    root.querySelector('.sce-sc-only').style.display = hasGhosts ? '' : 'none';
    root.querySelector('.sce-sc-skip').style.display = hasGhosts ? '' : 'none';
    root.querySelector('.sce-hidden-skip').style.display = hasHidden ? '' : 'none';
    if (!hasGhosts && !hasHidden) root.querySelector('.sce-sc-tools').style.display = 'none';
    root.querySelector('.sce-sc-summary-opt').style.display = hasSummary ? '' : 'none';

    root.querySelector('.sce-search').addEventListener('input', applySearch);

    root.querySelectorAll('.sce-opt').forEach(box => {
        const key = box.dataset.key;
        box.checked = Boolean(settings[key]);
        box.addEventListener('change', () => {
            settings[key] = box.checked;
            saveSettings();
            if (key === 'hideSystem') renderList();
        });
    });
    const sepSelect = root.querySelector('.sce-sep');
    sepSelect.value = settings.separator;
    sepSelect.addEventListener('change', () => { settings.separator = sepSelect.value; saveSettings(); });

    const getSelectedIndices = () => [...selected]
        .filter(i => i >= 0 && i < chat.length)
        .filter(i => !(settings.hideSystem && isSystemMessage(chat[i])))
        .sort((a, b) => a - b);

    root.querySelector('.sce-copy').addEventListener('click', async () => {
        const indices = getSelectedIndices();
        if (!indices.length) { toastr.warning('No messages selected.'); return; }
        try {
            await navigator.clipboard.writeText(buildText(indices, settings));
            toastr.success(`Copied ${indices.length} messages.`);
        } catch {
            toastr.error('Clipboard access was blocked by the browser.');
        }
    });

    renderList();

    return {
        element: root,
        getSelectedIndices,
        getFilename: () => safeFilename(root.querySelector('.sce-filename').value || defaultFilename()),
    };
}

async function openExportPicker() {
    const c = ctx();
    if (!c.chat || c.chat.length === 0) {
        toastr.info('Open a chat first — there are no messages to export.');
        return;
    }
    const settings = getSettings();
    const picker = buildPickerElement(settings);

    const popup = new c.Popup(picker.element, c.POPUP_TYPE.CONFIRM, '', {
        wide: true,
        large: true,
        okButton: 'Download .txt',
        cancelButton: 'Cancel',
        allowVerticalScrolling: true,
    });

    const result = await popup.show();
    if (result !== c.POPUP_RESULT.AFFIRMATIVE) return;

    const indices = picker.getSelectedIndices();
    if (!indices.length) {
        toastr.warning('No messages were selected, so nothing was downloaded.');
        return;
    }
    downloadText(buildText(indices, settings), picker.getFilename());
    toastr.success(`Exported ${indices.length} messages.`);
}

function addMenuButton() {
    if (document.getElementById('sce_menu_button')) return;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;
    const item = document.createElement('div');
    item.id = 'sce_menu_button';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.title = 'Choose messages and download them as a .txt file';
    item.innerHTML = '<div class="fa-solid fa-file-export extensionsMenuExtensionButton"></div><span>Export selected messages</span>';
    item.addEventListener('click', openExportPicker);
    menu.appendChild(item);
    return true;
}

function registerSlashCommand() {
    const c = ctx();
    try {
        if (c.SlashCommandParser && c.SlashCommand) {
            c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
                name: 'exportpick',
                callback: async () => { await openExportPicker(); return ''; },
                helpString: 'Opens a picker to choose chat messages and download them as a .txt file.',
            }));
        } else if (typeof c.registerSlashCommand === 'function') {
            c.registerSlashCommand('exportpick', async () => { await openExportPicker(); return ''; }, [],
                ' – choose chat messages and download them as a .txt file', true, true);
        }
    } catch (err) {
        console.warn('[Selective Chat Export] Could not register slash command:', err);
    }
}

function addSettingsPanel() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('sce_settings')) return;
    const panel = document.createElement('div');
    panel.id = 'sce_settings';
    panel.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Selective Chat Export</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <p>Pick which messages from the current chat go into a .txt file.</p>
                <div class="menu_button sce-open-from-settings">Open export picker</div>
                <small>Also available from the wand menu, or by typing <code>/exportpick</code>.</small>
            </div>
        </div>`;
    panel.querySelector('.sce-open-from-settings').addEventListener('click', openExportPicker);
    container.appendChild(panel);
}

jQuery(async () => {
    getSettings();
    addSettingsPanel();
    registerSlashCommand();
    if (!addMenuButton()) {
        // Wand menu may not exist yet on slow loads; try again once the app is ready.
        const { eventSource, event_types } = ctx();
        eventSource?.once?.(event_types.APP_READY, addMenuButton);
        setTimeout(addMenuButton, 2000);
    }
    console.log('[Selective Chat Export] loaded');
});
