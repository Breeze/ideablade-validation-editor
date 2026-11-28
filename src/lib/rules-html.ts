// The rules report (rule-statements.ts) as a page of its own, for File → Print Rules and the HTML / PDF exports. It
// is a complete HTML document with its styles inline and no scripts: the main process prints it from a hidden window
// (ipc/print.ts), and the HTML export is the same file, which opens in any browser.
//
// Page breaks: each map starts a new page, and a model type's section is kept on one page where it fits (Chrome
// moves it to the next page rather than splitting it); one longer than a page breaks between table rows, with the
// table's header repeated.

import type { ConditionText, ModelReport, PropertyReport, RuleStatement, RulesReport } from './rule-statements';

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const e = escapeHtml;

/** The sentence with its condition: "… must be given, only if Country is 'US'." */
export function sentenceWithCondition(rule: RuleStatement): string {
  if (!rule.condition?.text) return rule.sentence;
  return `${rule.sentence.replace(/[.!?]$/, '')}, only if ${rule.condition.text}.`;
}

function paragraphs(texts: string[] | undefined, className: string): string {
  return texts?.length ? texts.map((t) => `<p class="${className}">${e(t)}</p>`).join('') : '';
}

function conditionCode(condition: ConditionText | undefined, lead: string): string {
  if (!condition) return '';
  return `<div class="condition">${e(lead)}${condition.text ? ' This is the expression:' : ''}<code class="block">${e(condition.code)}</code></div>`;
}

function ruleHtml(rule: RuleStatement): string {
  const notes: string[] = [];
  if (rule.group) notes.push(`Checked when <b>${e(rule.group)}</b>.`);
  if (rule.async) notes.push('Checked in the background (asynchronously).');
  if (rule.propertyNames?.length) notes.push(`About: ${rule.propertyNames.map((p) => `<b>${e(p)}</b>`).join(', ')}.`);
  const parts = [`<p class="sentence">${e(sentenceWithCondition(rule))}</p>`];
  if (notes.length) parts.push(`<p class="notes">${notes.join(' ')}</p>`);
  if (rule.condition && !rule.condition.text) parts.push(conditionCode(rule.condition, 'Only if this holds:'));
  if (rule.code) parts.push(`<code class="block">${e(rule.code)}</code>`);
  if (rule.steps?.length) {
    parts.push(`<ol class="steps">${rule.steps.map((s) => `<li><code>${e(s.raw)}</code> ${e(s.explanation)}</li>`).join('')}</ol>`);
  }
  parts.push(paragraphs(rule.comment, 'comment'));
  const message = rule.message ? `“${e(rule.message)}”` : '<i>the validator’s own message</i>';
  const id = rule.keyNote ? e(rule.keyNote) : `<code>${e(rule.key)}</code>`;
  parts.push(`<p class="meta"><span>Message: ${message}</span><span>ID: ${id}</span></p>`);
  return `<div class="rule">${parts.join('')}</div>`;
}

function rulesList(rules: RuleStatement[]): string {
  return rules.map(ruleHtml).join('');
}

function lengthText(p: PropertyReport): string {
  if (p.minLength !== undefined && p.maxLength !== undefined) return `${p.minLength}–${p.maxLength}`;
  if (p.minLength !== undefined) return `at least ${p.minLength}`;
  if (p.maxLength !== undefined) return `at most ${p.maxLength}`;
  return '';
}

function propertyRow(p: PropertyReport): string {
  const rules = [paragraphs(p.comment, 'comment'), p.fromText ? `<p class="from">${e(p.fromText)}</p>` : '', rulesList(p.rules)].join('');
  return `<tr>
    <td><code>${e(p.name)}</code></td>
    <td>${p.displayName ? e(p.displayName) : ''}</td>
    <td class="center">${p.required === true ? 'Yes' : p.required === false ? 'No' : ''}</td>
    <td class="center">${e(lengthText(p))}</td>
    <td>${p.from ? `<code>${e(p.from)}</code>` : ''}</td>
    <td>${rules || '<span class="none">No rules of its own</span>'}</td>
  </tr>`;
}

function modelHtml(m: ModelReport): string {
  const head = [`<h2 id="${e(`model-${m.name}`)}">${e(m.name)}</h2>`];
  if (m.extendsText) head.push(`<p class="extends">${e(m.extendsText)}</p>`);
  if (m.condition) {
    head.push(
      m.condition.text
        ? `<p class="extends">When all changed records are checked together, these rules are checked only if ${e(m.condition.text)}.</p>`
        : conditionCode(m.condition, 'When all changed records are checked together, these rules are checked only if this holds:'),
    );
  }
  if (m.alsoIn.length) head.push(`<p class="also">Rules for it also come from ${m.alsoIn.map((l) => `<b>${e(l)}</b>`).join(', ')}; they are all shown here.</p>`);
  head.push(paragraphs(m.comment, 'comment'));
  const body: string[] = [];
  if (m.rules.length) body.push(`<h3>Rules for the whole ${e(m.name)}</h3>${rulesList(m.rules)}`);
  if (m.properties.length) {
    body.push(`<h3>Properties</h3>
      <table>
        <colgroup><col class="c-name"><col class="c-display"><col class="c-req"><col class="c-len"><col class="c-from"><col class="c-rules"></colgroup>
        <thead><tr><th>Property</th><th>Display name</th><th>Required</th><th>Length</th><th>From</th><th>Rules</th></tr></thead>
        <tbody>${m.properties.map(propertyRow).join('')}</tbody>
      </table>`);
  }
  if (!body.length) body.push('<p class="none">No rules of its own.</p>');
  return `<section class="model">${head.join('')}${body.join('')}</section>`;
}

export interface HtmlOptions {
  title?: string;
  /** When it was made, as text; default now. */
  date?: string;
}

/** The report as a complete HTML document. */
export function renderRulesHtml(report: RulesReport, options: HtmlOptions = {}): string {
  const title = options.title ?? 'Validation rules';
  const date = options.date ?? new Date().toLocaleString();
  const mapNames = report.maps.map((m) => m.label);
  const contents = report.maps
    .map((m) => `<li>${e(m.label)}${m.models.length ? `: ${m.models.map((x) => `<a href="#${e(`model-${x.name}`)}">${e(x.name)}</a>`).join(', ')}` : ''}</li>`)
    .join('');
  const global = report.global.rules.length
    ? `<section class="model global">
        <h2>Rules for every record</h2>
        <p class="extends">These apply to every model type, including those with no rules of their own.${report.global.sources.length ? ` From the settings of ${report.global.sources.map((s) => `<b>${e(s)}</b>`).join(', ')}.` : ''}</p>
        ${paragraphs(report.global.comment, 'comment')}
        ${rulesList(report.global.rules)}
      </section>`
    : '';
  const maps = report.maps
    .map(
      (m) => `<div class="map">
        <h1 class="map-title">${e(m.label)}</h1>
        ${paragraphs(m.comment, 'comment')}
        ${m.models.length ? m.models.map(modelHtml).join('') : '<p class="none">No model types of its own (they are shown under the map listed first).</p>'}
      </div>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${e(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header class="cover">
  <h1>${e(title)}</h1>
  <p class="sub">${e(mapNames.join(', '))} · ${report.modelCount} model type${report.modelCount === 1 ? '' : 's'} · ${report.ruleCount} rule${report.ruleCount === 1 ? '' : 's'} · ${e(date)}</p>
  <p class="howto">Each rule is written as a statement: what must be true of a record or one of its fields. A rule may apply <i>only if</i> something else holds, or only when a step such as <b>submit</b> checks it. Under each rule is the message the user sees, and its ID, which is the key the application reports the error with. Rules that can't be put into words are described by their comment or message, with the expression they check below. Where several files have rules for the same model type, the application uses all of them together, and so does this list.</p>
  ${report.maps.length ? `<ol class="contents">${contents}</ol>` : ''}
</header>
${global}
${maps}
</body>
</html>
`;
}

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.4 "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; color: #1b1b1b; margin: 0; padding: 24px 32px; background: #fff; }
h1, h2, h3 { line-height: 1.2; break-after: avoid; page-break-after: avoid; }
.cover h1 { font-size: 22pt; margin: 0 0 4px; }
.sub { color: #555; margin: 0 0 12px; }
.howto { max-width: 52em; }
.contents { color: #444; padding-left: 1.4em; }
.contents a { color: inherit; }
.map { break-before: page; page-break-before: always; }
.map-title { font-size: 16pt; border-bottom: 2px solid #2b5797; padding-bottom: 4px; margin: 0 0 8px; color: #2b5797; }
.model { break-inside: avoid; page-break-inside: avoid; margin: 18px 0 26px; }
.model h2 { font-size: 14pt; margin: 0 0 4px; }
.model.global { border: 1px solid #c8d3e6; border-radius: 4px; padding: 10px 14px; }
h3 { font-size: 11pt; margin: 14px 0 6px; color: #333; }
p { margin: 4px 0; }
.extends, .also, .from { color: #333; }
.comment { color: #555; font-style: italic; }
.none { color: #888; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { border: 1px solid #cfcfcf; padding: 5px 6px; vertical-align: top; text-align: left; overflow-wrap: anywhere; }
th { background: #eef2f8; font-weight: 600; font-size: 9.5pt; overflow-wrap: normal; }
.center { text-align: center; }
col.c-name { width: 14%; } col.c-display { width: 11%; } col.c-req { width: 10%; } col.c-len { width: 9%; } col.c-from { width: 12%; } col.c-rules { width: 44%; }
.rule { margin: 0 0 8px; padding: 0 0 6px; border-bottom: 1px dotted #d6d6d6; break-inside: avoid; page-break-inside: avoid; }
.rule:last-child { border-bottom: none; margin-bottom: 0; padding-bottom: 0; }
.model > .rule { padding-left: 2px; }
.sentence { font-weight: 600; }
.notes { color: #333; }
.meta { color: #555; font-size: 9pt; display: flex; flex-wrap: wrap; gap: 4px 16px; }
code { font-family: Consolas, "Cascadia Mono", Menlo, monospace; font-size: 9pt; background: #f3f3f3; padding: 0 3px; border-radius: 2px; }
code.block { display: block; white-space: pre-wrap; overflow-wrap: anywhere; padding: 4px 6px; margin: 4px 0; border-left: 3px solid #c8d3e6; }
.condition { margin: 4px 0; }
.steps { margin: 4px 0; padding-left: 1.6em; color: #333; font-size: 9.5pt; }
@page { margin: 16mm 14mm; }
@media print { body { padding: 0; } a { text-decoration: none; } }
`;
