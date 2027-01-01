/* global window, crypto */
// These functions run in the chart page and in the offline editor fixture.
export function readDiagnostics(m) {
  const model = m?.editor.getModel();
  if (!model?.uri) return null;
  const markers = m.env.editor.getModelMarkers?.({ resource: model.uri });
  if (!Array.isArray(markers)) return null;
  const errors = [], warnings = [];
  for (const marker of markers) {
    const { startLineNumber: line, startColumn: column, message, severity } = marker;
    if (![1, 2, 4, 8].includes(severity)) return null;
    if (severity === 8) errors.push({ line, column, message, severity });
    if (severity === 4) warnings.push({ line, column, message, severity });
  }
  return { has_errors: errors.length > 0, error_count: errors.length, warning_count: warnings.length, errors, warnings };
}

export async function applyOnChart(findEditor, diagnostics, expectedHash) {
  const m = findEditor();
  const model = m?.editor.getModel();
  const activeChart = () => window.TradingViewApi?._activeChartWidgetWV?.value();
  const chart = activeChart();
  const stop = (code, error) => ({ status: 'not_started', code, error, button_clicked: null });
  if (!model) return stop('PINE_EDITOR_UNAVAILABLE', 'A unique Pine editor is required.');
  if (!chart?.getAllStudies) return stop('PINE_CHART_UNAVAILABLE', 'Chart studies are unavailable.');
  const readOnly = m.env.editor.EditorOption?.readOnly;
  if (readOnly != null && m.editor.getOption(readOnly)) return stop('PINE_READ_ONLY', 'The Pine editor is read-only.');

  const version = model.getVersionId();
  const originalText = m.editor.getValue();
  const text = originalText.replace(/\r\n?/g, '\n');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const source_sha256 = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
  const info = { source_sha256, line_count: text.split('\n').length, char_count: text.length };
  if (expectedHash && source_sha256 !== expectedHash) {
    return { ...info, ...stop('PINE_SOURCE_MISMATCH', 'Editor source differs from the expected SHA-256.') };
  }
  const sameBuffer = () => findEditor()?.editor === m.editor && m.editor.getModel() === model &&
    model.getVersionId() === version && m.editor.getValue() === originalText;
  if (chart !== activeChart()) return stop('PINE_CHART_CHANGED', 'The active chart changed before Apply.');
  if (!sameBuffer()) return stop('PINE_SOURCE_CHANGED', 'The editor or source changed before Apply.');

  const before = diagnostics(m);
  if (!before) return stop('PINE_DIAGNOSTICS_UNAVAILABLE', 'Cannot read compiler diagnostics.');
  const panel = m.container.closest('.tv-script-widget, [data-name="pine-dialog"], .pine-editor-container, [data-name="pine-editor"], [role="dialog"], [class*="layout__area--bottom"]');
  const controls = panel?.querySelectorAll('[data-qa-id="add-script-to-chart"], [data-qa-id="update-script-on-chart"]') || [];
  const buttons = Array.from(controls).filter(b => {
    if (!b.matches('button, [role="button"]') || !b.getClientRects().length ||
        b.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]')) return false;
    const labels = [b.className, b.textContent, b.title, b.getAttribute('aria-label'), b.getAttribute('data-name')];
    return !labels.some(label => /save|publish|保存|发布/i.test(label || ''));
  });
  if (buttons.length !== 1) return stop('PINE_APPLY_UNAVAILABLE', 'No unique enabled Pine Apply control. Nothing clicked.');

  // Accept only literal titles. Expressions or ambiguous matches cannot prove identity.
  const declaration = text.match(/^[ \t]*(?:indicator|strategy|study)\s*\(\s*(?:title\s*=\s*)?(?:"((?:[^"\\\n]|\\["\\])*)"|'((?:[^'\\\n]|\\['\\])*)')\s*[,)]/m);
  const title = (declaration?.[1] || declaration?.[2])?.replace(/\\(["'\\])/g, '$1');
  const studies = () => chart.getAllStudies().map(s => {
    const name = s.name || s.title;
    let revision = s.version;
    if (name === title && revision == null) {
      try {
        const inputs = chart.getStudyById(s.id).getInputValues();
        revision = inputs.find(input => input.id === 'pineVersion')?.value;
      } catch { /* Some Desktop builds expose no study revision. */ }
    }
    if (typeof revision !== 'string' && !Number.isFinite(revision)) revision = undefined;
    return { id: s.id, name, version: revision };
  });
  const original = studies();
  // Never treat an empty marker list or a pre-existing console message as completion.
  const messages = () => Array.from(panel.querySelectorAll('table[class*="messages-"] > tbody > tr, [class*="consoleRow"], [class*="consoleLine"], [class^="log-"], [class*=" log-"]'),
    row => row.textContent.trim());
  const stripTime = row => row.replace(/^(?:\d{4}-\d\d-\d\d\s+)?\d{1,2}:\d\d:\d\d(?:\s*[AP]M)?\s*/i, '');
  const isStart = line => /^(?:Compiling|正在编译|编译中)[.…。]*$/i.test(line);
  const added = /^(?:Added to chart|已添加到图表)[.。]?$/i;
  const updated = /^(?:Updated on chart|已在图表上更新)[.。]?$/i;
  const isError = line => /^(?:Error\b|Compilation failed\b|错误|编译失败)/i.test(line);
  const previous = messages();
  const prior = previous.map(stripTime);
  const priorStart = prior.findLastIndex(isStart);
  if (priorStart >= 0 && !prior.slice(priorStart + 1).some(line => added.test(line) || updated.test(line) || isError(line))) {
    return stop('PINE_COMPILE_BUSY', 'A compile is already pending. Check its result before applying again.');
  }
  const button = buttons[0];
  const button_clicked = button.getAttribute('data-qa-id');
  // Desktop 4 routes Update on a named script through saveScript().
  // Add with unsaved edits can also open a save confirmation.
  if ((m.facade || window.TradingViewApi?._pineEditorApi) && m.facade?.isDraft?.() !== true &&
      (button_clicked === 'update-script-on-chart' || m.facade?.isModified?.() !== false)) {
    return stop('PINE_SAVE_REQUIRED', 'Apply may save this named document. Use a separate draft or check the source with pine_check.');
  }
  const unknown = (code, error) => ({ ...info, status: 'unknown', button_clicked, code, error });
  const start = Date.now();
  button.click();
  // Desktop 4 renders the disabled Apply button on the next UI turn.
  // A late console line alone cannot establish which click started a run.
  const atClick = messages();
  const busy = () => button.disabled === true || button.getAttribute('aria-disabled') === 'true' ||
    button.getAttribute('aria-busy') === 'true';
  const startedHere = previous.every((line, i) => atClick[i] === line) &&
    atClick.slice(previous.length).map(stripTime).some(isStart);
  if (!startedHere && !busy()) await new Promise(resolve => setTimeout(resolve, 0));
  const busyAtClick = busy();
  let last, current, asyncStartSeen = false;
  while (Date.now() - start < 10000) {
    await new Promise(resolve => setTimeout(resolve, 200));
    if (!sameBuffer()) return unknown('PINE_SOURCE_CHANGED', 'The editor or source changed after Apply. Check the chart before retrying.');
    if (activeChart() !== chart) return unknown('PINE_CHART_CHANGED', 'The active chart changed after Apply.');
    current = diagnostics(m);
    if (!current) return unknown('PINE_DIAGNOSTICS_UNAVAILABLE', 'Compiler diagnostics became unavailable.');

    const rows = messages();
    const lines = rows.slice(previous.length).map(stripTime);
    if ((!startedHere && !busyAtClick) || !previous.every((line, i) => rows[i] === line) ||
        !atClick.every((line, i) => rows[i] === line) || lines.filter(isStart).length > 1) {
      return { ...current, ...unknown('PINE_UNCONFIRMED', 'Could not tie one compile start to this click. Inspect the chart before retrying.') };
    }
    const started = lines.findIndex(isStart);
    if (started < 0) {
      if (!busy() || JSON.stringify(studies()) !== JSON.stringify(original)) {
        return { ...current, ...unknown('PINE_UNCONFIRMED', 'Apply settled or the chart changed before the compile started.') };
      }
      continue;
    }
    const compiled = lines.findIndex((line, i) => i > started && /^(?:Compiled|编译完成|编译成功)[.。]?$/i.test(line));
    const matches = studies().filter(s => s.id != null && title && s.name === title);
    const study = matches.length === 1 ? matches[0] : null;
    const old = study && original.find(s => s.id === study.id);
    const changed = study && (!old || (old.name === title && old.version != null && study.version != null &&
      String(old.version) !== String(study.version)));
    const receipt = old ? updated : added;
    const applied = compiled > started && lines.slice(compiled + 1).some(line => receipt.test(line)) &&
      !lines.some(isError);
    if (!startedHere && !asyncStartSeen) {
      if (!busy() && !applied) return { ...current, ...unknown('PINE_UNCONFIRMED', 'Compile start was not observed while Apply was busy.') };
      asyncStartSeen = true;
    }
    const evidence = JSON.stringify([current, study, applied]);
    // Desktop can leave Add disabled after success. Only aria-busy
    // explicitly signals ongoing work once receipts and a study agree.
    const settled = last === evidence && button.getAttribute('aria-busy') !== 'true' &&
      (!busy() || (applied && changed && !current.has_errors));
    last = evidence;
    if (!settled) continue;
    if (current.has_errors) {
      const isNew = err => !before.errors.some(old => old.line === err.line && old.column === err.column && old.message === err.message);
      if (current.errors.some(isNew) && (startedHere || lines.slice(started + 1).some(isError))) {
        return { ...info, status: 'failed', code: 'PINE_COMPILE_ERROR', error: 'New compiler errors.', ...current, button_clicked };
      }
    } else if (applied && changed) {
      return { ...info, status: 'verified', ...current, button_clicked, study, study_added: !old };
    }
  }
  return { ...current, ...unknown('PINE_UNCONFIRMED', 'No conclusive new compile result. Inspect the chart before retrying.') };
}
