// Source templates. renderModule(m, bug) returns the files of one module; bug = { aspect, k } or null.
// Style picks live in m.v and never depend on the bug, so a clean module and its broken twin differ only at the defect.
import { MODULES, rng, shuffle } from './spec.mjs';

const EXPORTS = {
  money: ['roundMoney'],
  errors: ['AppError', 'notFound', 'limitReached', 'badState', 'invalidInput'],
  audit: ['audit', 'auditor'],
  config: ['config', 'limitsFor'],
  clock: ['now', 'utcDay', 'addUtcDays'],
  events: ['emit', 'on', 'topicChannel'],
  topics: ['TOPICS'],
  store: ['openTable', 'isActive', 'nextId'],
  access: ['can', 'requirePermission', 'guarded'],
  http: ['ok', 'defineRoutes'],
  checks: ['isBlank', 'isCalendarDay'],
};
function withImports(note, extra, body) {
  const lines = Object.entries(EXPORTS).flatMap(([file, names]) => {
    const used = names.filter((n) => new RegExp(`(?<![\\w.'"$])${n}(?=${n.length < 4 ? '\\(' : '[(.;),]'})`).test(body));
    return used.length ? [`import { ${used.join(', ')} } from '../../shared/${file}.js';`] : [];
  });
  return `// ${note}\n${[...lines, ...extra].join('\n')}\n\n${body.trim()}\n`;
}
const layout = (m, salt, heads, blocks) => [...heads.filter(Boolean), ...shuffle(blocks.filter(Boolean), rng(`${m.name}${salt}`))].join('\n\n');
const some = (m, salt, list, count) => shuffle(list, rng(`${m.name}:${salt}`)).slice(0, count);
const pad = (text, by = '  ') => text.replace(/^(?=.)/gm, by);

// ---- shared idioms, clean and broken ----
function limit(m, key, bug) {
  const site = bug?.aspect === 'limits' && ['perOwner', 'pageSize', 'noteLength'][bug.k % 3] === key;
  const value = m.limits[key];
  const word = { perOwner: 'MAX_OPEN', pageSize: 'PAGE_CAP', noteLength: 'NOTE_MAX' }[key];
  if (site) {
    return [
      { use: `${value}` },
      { use: word, head: `const ${word} = ${value};` },
      { use: 'ceiling', head: `const { ${key}: ceiling } = limitsFor('${m.name}');` },
      { use: `Math.min(limitsFor('${m.name}').${key}, ${value})` },
      { use: `SETTINGS.${key}`, head: `const SETTINGS = { ${key}: ${value}, strict: true };` },
    ][bug.k % 5];
  }
  return [
    { use: `limitsFor('${m.name}').${key}` },
    { use: `config.limits['${m.name}'].${key}` },
    { use: `cap('${key}')`, head: `const cap = (key) => limitsFor('${m.name}')[key];` },
  ][m.v.limit];
}
function raise(m, code, message, bug, details) {
  const tail = details ? `, ${details}` : '';
  if (bug?.aspect === 'errors' && ['NOT_FOUND', 'LIMIT', 'STATE', 'INVALID'][bug.k % 4] === code) {
    return [
      `throw new Error(${message});`,
      `throw { code: '${code}', message: ${message} };`,
      `throw Object.assign(new Error(${message}), { code: '${code}' });`,
      `bail(${message});`,
      `throw new AppError(${message});`,
    ][bug.k % 5];
  }
  const factory = { NOT_FOUND: 'notFound', LIMIT: 'limitReached', STATE: 'badState', INVALID: 'invalidInput' }[code];
  return [`throw new AppError('${code}', ${message}${tail});`, `throw ${factory}(${message}${tail});`, `fail('${code}', ${message}${tail});`][m.v.err];
}
const raiseHelpers = (body) => [
  /\bfail\(/.test(body) && 'function fail(code, message, details) {\n  throw new AppError(code, message, details);\n}',
  /\bbail\(/.test(body) && "function bail(reason) {\n  const problem = new Error(reason);\n  problem.name = 'ModuleError';\n  throw problem;\n}",
];
// Returns the statements that end a function with a money amount.
function money(m, site, expr, bug) {
  if (bug?.aspect === 'money' && ['total', 'owner', 'row'][bug.k % 3] === site) {
    return [`${expr}`, `Math.round((${expr}) * 100) / 100`, `Number((${expr}).toFixed(2))`, `toCents(${expr})`, `Math.trunc((${expr}) * 100) / 100`][bug.k % 5];
  }
  return [`roundMoney(${expr})`, `asMoney(${expr})`, `settle(${expr})`][m.v.round];
}
const moneyHelpers = (body) => [
  /\basMoney\(/.test(body) && 'const asMoney = (amount) => roundMoney(amount);',
  /\bsettle\(/.test(body) && 'function settle(amount) {\n  const settled = roundMoney(amount);\n  return settled === 0 ? 0 : settled;\n}',
  /\btoCents\(/.test(body) && 'const toCents = (amount) => Math.floor(amount * 100) / 100;',
];

// ---- repo ----
function repo(m, bug) {
  const { R, live, page, repo: style } = m.v;
  const soft = bug?.aspect === 'softDelete' ? bug.k % 6 : -1;
  const off = bug?.aspect === 'pagination' ? bug.k % 6 : -1;
  const cap = limit(m, 'pageSize', bug);
  const liveExpr = [`table.all().filter((${R}) => !${R}.deletedAt)`, 'visible()', 'collect()', 'table.all().filter(isActive)'][live];
  const listSource = { 0: 'table.all()', 1: `table.all().filter((${R}) => !${R}.deleted)`, 2: `table.all().filter((${R}) => ${R}.status !== 'deleted')`, 3: 'table.all()', 5: 'visible()' }[soft] ?? liveExpr;
  const kindSource = { 4: 'table.all()', 5: 'visible()', 1: `table.all().filter((${R}) => !${R}.deleted)` }[soft] ?? liveExpr;
  const lateFilter = soft === 3 ? `.filter((${R}) => !${R}.deletedAt)` : '';
  const cleanWindow = [
    ['const start = (page - 1) * size;', 'rows.slice(start, start + size)', 'Math.ceil(rows.length / size)', 'start + size < rows.length'],
    ['const pages = Math.ceil(rows.length / size);', `rows.filter((_, index) => Math.floor(index / size) === page - 1)`, 'pages', 'page < pages'],
    ['const end = page * size;', 'rows.slice(end - size, end)', 'Math.ceil(rows.length / size)', 'rows.length > end'],
    ['const start = size * (page - 1);\nconst slice = [];\nfor (let i = start; i < start + size && i < rows.length; i += 1) slice.push(rows[i]);', 'slice', 'Math.ceil(rows.length / size)', 'start + slice.length < rows.length'],
  ][page];
  const w = off < 0 ? cleanWindow : [
    ['const start = page * size;', 'rows.slice(start, start + size)', 'Math.ceil(rows.length / size)', 'start + size < rows.length'],
    ['const start = (page - 1) * size;', 'rows.slice(start, start + size - 1)', 'Math.ceil(rows.length / size)', 'start + size < rows.length'],
    ['const end = page * size;', 'rows.slice(end - size, end)', 'Math.ceil(rows.length / size)', 'rows.length >= end'],
    ['const pages = Math.floor(rows.length / size) + 1;', 'rows.slice((page - 1) * size, page * size)', 'pages', 'page * size < rows.length'],
    ['const start = size * (page - 1);\nconst slice = [];\nfor (let i = start; i <= start + size && i < rows.length; i += 1) slice.push(rows[i]);', 'slice', 'Math.ceil(rows.length / size)', 'start + size < rows.length'],
    ['const last = Math.ceil(rows.length / size);', 'rows.filter((_, index) => Math.ceil(index / size) === page - 1)', 'last', 'page < last'],
  ][off];
  const pagesField = w[2] === 'pages' ? 'pages' : `pages: ${w[2]}`;
  const core = [
    `function insert(${R}) {\n  return table.put(${R}.id, ${R});\n}`,
    `function byId(id) {\n  return table.get(id) ?? null;\n}`,
    `function save(${R}) {\n  if (!table.get(${R}.id)) return null;\n  return table.put(${R}.id, ${R});\n}`,
    `function list({ page = 1, pageSize = 20, status, ownerId } = {}) {
  const size = Math.min(Math.max(1, pageSize), ${cap.use});
  const rows = ${listSource}
    .filter((${R}) => (status ? ${R}.status === status : true))
    .filter((${R}) => (ownerId ? ${R}.ownerId === ownerId : true));
${pad(w[0])}
  return {
    items: ${w[1]}${lateFilter},
    page,
    pageSize: size,
    total: rows.length,
    ${pagesField},
    hasNext: ${w[3]},
  };
}`,
    `function by${m.entity}Kind(${m.kind}) {\n  return ${kindSource}.filter((${R}) => ${R}.${m.kind} === ${m.kind});\n}`,
    `function ownedBy(ownerId) {\n  return table.all().filter((${R}) => ${R}.ownerId === ownerId && !${R}.deletedAt);\n}`,
  ];
  const helpers = [
    soft === 5 ? `function visible({ withRemoved = true } = {}) {\n  return table.all().filter((${R}) => withRemoved || !${R}.deletedAt);\n}`
      : [listSource, kindSource].includes('visible()') && `function visible({ withRemoved = false } = {}) {\n  return table.all().filter((${R}) => withRemoved || !${R}.deletedAt);\n}`,
    [listSource, kindSource].includes('collect()') && `function collect() {\n  const kept = [];\n  for (const ${R} of table.all()) {\n    if (${R}.deletedAt) continue;\n    kept.push(${R});\n  }\n  return kept;\n}`,
  ];
  const extras = [
    ['latestFor', `function latestFor(ownerId) {\n  return ownedBy(ownerId).at(-1) ?? null;\n}`],
    ['statusCounts', `function statusCounts(ownerId) {\n  const counts = {};\n  for (const ${R} of ownedBy(ownerId)) counts[${R}.status] = (counts[${R}.status] ?? 0) + 1;\n  return counts;\n}`],
    ['searchOwned', `function searchOwned(ownerId, text) {\n  const needle = text.trim().toLowerCase();\n  if (!needle) return [];\n  return ownedBy(ownerId).filter((${R}) => ${R}.${m.label}.toLowerCase().includes(needle));\n}`],
    ['exists', `function exists(id) {\n  const ${R} = table.get(id);\n  return Boolean(${R} && !${R}.deletedAt);\n}`],
    ['touchedSince', `function touchedSince(ownerId, iso) {\n  return ownedBy(ownerId)\n    .filter((${R}) => ${R}.updatedAt > iso)\n    .map((${R}) => ${R}.id);\n}`],
  ];
  const chosen = some(m, 'repo', extras, 2 + (m.index % 3));
  const names = ['insert', 'byId', 'save', 'list', 'byKind', 'ownedBy', ...chosen.map(([n]) => n)];
  const blocks = [...core, ...helpers, ...chosen.map(([, code]) => code)].map((b) => b && b.replaceAll(`by${m.entity}Kind`, 'byKind'));
  const note = `Storage for ${m.name}. Rows are kept in insertion order; removal only marks a row.`;
  const open = `const table = openTable('${m.name}');`;
  if (style === 0) return withImports(note, [], layout(m, 'repo', [open, cap.head], blocks.map((b) => b && (names.some((n) => b.startsWith(`function ${n}(`)) ? `export ${b}` : b))));
  const listing = `{\n  ${names.join(',\n  ')},\n}`;
  if (style === 1) return withImports(note, [], `${layout(m, 'repo', [open, cap.head], blocks)}\n\nexport const ${m.one}Repo = ${listing};`);
  const inner = layout(m, 'repo', [], blocks);
  return withImports(note, [], `${cap.head ? `${cap.head}\n\n` : ''}export function build${m.entity}Repo(table) {\n${pad(inner)}\n\n${pad(`return ${listing};`)}\n}\n\nexport const ${m.one}Repo = build${m.entity}Repo(openTable('${m.name}'));`);
}

// ---- service ----
function auditLine(m, verb, bug) {
  const { R, C, aud } = m.v;
  const direct = (actor, id) => `audit({ actor: ${C}.${actor}, action: '${m.name}.${verb}', entity: '${m.name}', id: ${R}.${id} });`;
  const clean = [direct('userId', 'id'), `trail(${C}, '${verb}', ${R});`, `track(${C}.userId, '${verb}', ${R}.id);`][aud];
  if (bug?.aspect !== 'audit' || ['remove', 'update', 'create', 'advance'][bug.k % 4] !== verb) return clean;
  return ['', `if (${C}.trace) ${clean}`, direct('userId', 'ref'), `const logEntry = () => ${clean}`, direct('user', 'id')][bug.k % 5];
}
function emitLine(m, verb) {
  const { R } = m.v;
  if (!m.emit?.verbs.includes(verb)) return '';
  const past = { create: 'created', update: 'updated', remove: 'removed' }[verb];
  return [
    `emit(TOPICS.${m.snake}_${past?.toUpperCase()}, { id: ${R}.id });`,
    `emit(\`\${SCOPE}.${past}\`, { id: ${R}.id, ownerId: ${R}.ownerId });`,
    `announce('${past}', ${R});`,
    `emit(STATUS_TOPICS[${R}.status], { id: ${R}.id });`,
  ][m.emit.style];
}
const topicExpr = (r) => [`TOPICS.${r.module.snake}_${r.past?.toUpperCase()}`, `'${r.topic}'`, null, `['${r.module.name}', '${r.topic.split('/')[1]}'].join('/')`][r.style];
function watchBlocks(m) {
  if (!m.watch) return [];
  const handler = `const activity = new Map();`;
  const direct = m.watch.refs.filter((r) => r.style !== 2);
  const viaChannel = m.watch.refs.filter((r) => r.style === 2).map((r) => `  topicChannel('${r.module.name}').listen('${r.past}', noteActivity);`);
  const note = `function noteActivity(message) {\n  activity.set(message.id, (activity.get(message.id) ?? 0) + 1);\n}`;
  const lines = m.watch.style === 0 || !direct.length
    ? direct.map((r) => `  on(${topicExpr(r)}, noteActivity);`)
    : [`  const sources = [${direct.map(topicExpr).join(', ')}];`, '  sources.forEach((source) => on(source, noteActivity));'];
  return [handler, note, `export function ${m.fn.watch}() {\n${[...lines, ...viaChannel].join('\n')}\n}`, `export function ${m.one}ActivityFor(id) {\n  return activity.get(id) ?? 0;\n}`];
}
function dueBody(m, bug) {
  const { R } = m.v;
  const k = bug?.aspect === 'dates' && bug.k % 3 === 2 ? Math.floor(bug.k / 3) % 3 : -1;
  const iso = "${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}";
  if (k >= 0) {
    return [
      `const date = new Date(${R}.createdAt);\n  date.setDate(date.getDate() + FOLLOW_UP_DAYS);\n  return date.toISOString().slice(0, 10);`,
      `const from = new Date(${R}.createdAt);\n  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + FOLLOW_UP_DAYS);\n  return \`${iso}\`;`,
      `const date = new Date(Date.parse(${R}.createdAt) + FOLLOW_UP_DAYS * 86_400_000);\n  return date.toLocaleDateString('sv-SE');`,
    ][k];
  }
  return [
    `return utcDay(addUtcDays(${R}.createdAt, FOLLOW_UP_DAYS));`,
    `const date = new Date(${R}.createdAt);\n  date.setUTCDate(date.getUTCDate() + FOLLOW_UP_DAYS);\n  return date.toISOString().slice(0, 10);`,
    `const moment = Date.parse(${R}.createdAt) + FOLLOW_UP_DAYS * 86_400_000;\n  return new Date(moment).toISOString().slice(0, 10);`,
  ][m.v.due];
}
function service(m, bug) {
  const { R, I, C, raw, must, aud, repo: style } = m.v;
  const f = m.fn;
  const cap = limit(m, 'perOwner', bug);
  const amount = [`${R}.${m.qty} * ${R}.${m.price} * (1 + TAX_SHARE)`, `${R}.${m.qty} * ${R}.${m.price} * (1 - REBATE) + HANDLING`,
    `Math.min(${R}.${m.qty}, FULL_PRICE_UP_TO) * ${R}.${m.price} + Math.max(${R}.${m.qty} - FULL_PRICE_UP_TO, 0) * ${R}.${m.price} * 0.85`,
    `${R}.${m.qty} * ${R}.${m.price} * (WEIGHTS[${R}.${m.kind}] ?? 1)`][m.shape];
  const constants = [`const TAX_SHARE = ${m.tax};`, `const REBATE = ${m.rebate};\nconst HANDLING = ${m.handling};`, `const FULL_PRICE_UP_TO = ${m.tierAt};`,
    `const WEIGHTS = { ${m.kinds.map((k, i) => `${k}: ${m.factors[i]}`).join(', ')} };`][m.shape];
  const steps = (verb) => [auditLine(m, verb, bug), emitLine(m, verb)].filter(Boolean).map((s) => `  ${s}\n`).join('');
  const save = (extra) => `repo.save({ ...current, ${extra}, updatedAt: now().toISOString() })`;
  const core = [
    `function ${must}(id) {\n  const ${R} = repo.byId(id);\n  if (!${R} || ${R}.deletedAt) ${raise(m, 'NOT_FOUND', `\`${m.one} \${id} does not exist\``, bug)}\n  return ${R};\n}`,
    `export function ${f.create}(${C}, ${I}) {
  const clean = ${f.check}(${I});
  if (repo.ownedBy(${C}.userId).length >= ${cap.use}) {
    ${raise(m, 'LIMIT', `'too many ${m.name} for this owner'`, bug)}
  }
  const stamp = now().toISOString();
  const ${R} = repo.insert({
    ...clean,
    id: nextId('${m.prefix}'),
    ownerId: ${C}.userId,
    status: FLOW[0],
    createdAt: stamp,
    updatedAt: stamp,
    deletedAt: null,
  });
${steps('create')}  return ${R};\n}`,
    `export function ${f.update}(${C}, id, patch) {
  const current = ${must}(id);
  if (current.status === FLOW.at(-1)) ${raise(m, 'STATE', `\`${m.one} \${id} is final\``, bug)}
  const ${R} = ${save(`...${f.checkPatch}(patch)`)};
${steps('update')}  return ${R};\n}`,
    `export function ${f.advance}(${C}, id) {
  const current = ${must}(id);
  const following = FLOW[FLOW.indexOf(current.status) + 1];
  if (!following) ${raise(m, 'STATE', `\`${m.one} \${id} cannot move past \${current.status}\``, bug)}
  const ${R} = ${save('status: following')};
${steps('advance')}  return ${R};\n}`,
    `export function ${f.remove}(${C}, id) {
  const current = ${must}(id);
  const ${R} = ${save('deletedAt: now().toISOString()')};
${steps('remove')}  return { id: ${R}.id, removed: true };\n}`,
    `export function ${f.get}(${C}, id) {\n  return ${must}(id);\n}`,
    `export function ${f.list}(${C}, query = {}) {\n  return repo.list(query);\n}`,
    `export function ${f.byKind}(${C}, ${m.kind}) {\n  return repo.byKind(${m.kind});\n}`,
    `function ${raw}(${R}) {\n  return ${amount};\n}`,
    `export function ${f.total}(${R}) {\n  return ${money(m, 'total', `${raw}(${R})`, bug)};\n}`,
    `export function ${f.ownerTotal}(ownerId) {\n  const sum = repo.ownedBy(ownerId).reduce((acc, ${R}) => acc + ${raw}(${R}), 0);\n  return ${money(m, 'owner', 'sum', bug)};\n}`,
    `export function ${f.due}(${R}) {\n  ${dueBody(m, bug)}\n}`,
    m.deadEmit && `function legacyNotify(${R}) {\n  // Kept for the old importer, which was switched off.\n  emit(${topicExpr(m.deadEmit)}, { id: ${R}.id, legacy: true });\n}`,
  ];
  const text = core.filter(Boolean).join('\n');
  const heads = [
    `const FLOW = [${m.flow.map((s) => `'${s}'`).join(', ')}];\nconst FOLLOW_UP_DAYS = ${m.term};\n${constants}`,
    cap.head,
    aud === 2 && `const track = auditor('${m.name}');`,
    m.emit?.style === 1 && `const SCOPE = '${m.name}';`,
    m.emit?.style === 3 && `const STATUS_TOPICS = Object.fromEntries(FLOW.slice(1).map((step) => [step, \`${m.name}/\${step}\`]));`,
    ...moneyHelpers(text).filter((h) => h && h.startsWith('const')),
  ];
  const blocks = [
    ...core, ...raiseHelpers(text), ...moneyHelpers(text).filter((h) => h && h.startsWith('function')),
    aud === 1 && `function trail(${C}, verb, ${R}) {\n  audit({ actor: ${C}.userId, action: \`${m.name}.\${verb}\`, entity: '${m.name}', id: ${R}.id });\n}`,
    m.emit?.style === 2 && `function announce(verb, ${R}) {\n  topicChannel('${m.name}').send(verb, { id: ${R}.id });\n}`,
  ];
  const [activity, ...watch] = watchBlocks(m);
  const imports = [
    style === 0 ? "import * as repo from './repo.js';" : `import { ${m.one}Repo as repo } from './repo.js';`,
    `import { ${f.check}, ${f.checkPatch} } from './validate.js';`,
  ];
  return withImports(`Business rules for ${m.name}.`, imports, layout(m, 'service', [...heads, activity], [...blocks, ...watch]));
}

// ---- format ----
function format(m, bug) {
  const { R } = m.v;
  const f = m.fn;
  const site = bug?.aspect === 'dates' ? bug.k % 3 : -1;
  const form = bug ? Math.floor(bug.k / 3) % 3 : 0;
  const p2 = (x) => `\${String(${x}).padStart(2, '0')}`;
  const calendar = (cut, broken, style) => {
    const local = cut === 10 ? `\`\${date.getFullYear()}-${p2('date.getMonth() + 1')}-${p2('date.getDate()')}\`` : `\`\${date.getFullYear()}-${p2('date.getMonth() + 1')}\``;
    const date = `const date = new Date(${R}.createdAt);\n  `;
    if (broken) {
      return [`${date}return ${local};`, `${date}return date.toLocaleDateString('sv-SE').slice(0, ${cut});`,
        `${date}const shifted = date.getTime() - date.getTimezoneOffset() * 60_000;\n  return new Date(shifted).toISOString().slice(0, ${cut});`][form];
    }
    return [`return utcDay(${R}.createdAt)${cut === 10 ? '' : `.slice(0, ${cut})`};`, `return new Date(${R}.createdAt).toISOString().slice(0, ${cut});`,
      `${date}return ${local.replaceAll('date.get', 'date.getUTC')};`][style];
  };
  const core = [
    `export function ${f.day}(${R}) {\n  ${calendar(10, site === 0, m.v.day)}\n}`,
    `export function ${f.month}(${R}) {\n  ${calendar(7, site === 1, m.v.month)}\n}`,
    `export function ${f.row}(${R}) {
  return {
    id: ${R}.id,
    ${m.label}: ${R}.${m.label},
    ${m.kind}: ${R}.${m.kind},
    status: ${R}.status,
    net: ${money(m, 'row', `${R}.${m.qty} * ${R}.${m.price}`, bug)},
    day: ${f.day}(${R}),
  };\n}`,
    `export function describe${m.entity}(${R}) {\n  return \`\${${R}.id} \${${R}.${m.label}} (\${${R}.status}) \${${f.day}(${R})}\`;\n}`,
  ];
  const extras = [
    `export function group${m.many}ByMonth(rows) {\n  const groups = new Map();\n  for (const ${R} of rows) {\n    const key = ${f.month}(${R});\n    groups.set(key, [...(groups.get(key) ?? []), ${R}.id]);\n  }\n  return Object.fromEntries(groups);\n}`,
    `const escapeCell = (value) => {\n  const text = String(value ?? '');\n  return /[",\\n]/.test(text) ? \`"\${text.replaceAll('"', '""')}"\` : text;\n};\n\nexport function ${m.one}Csv(rows) {\n  const lines = rows.map((${R}) => Object.values(${f.row}(${R})).map(escapeCell).join(','));\n  return ['id,${m.label},${m.kind},status,net,day', ...lines].join('\\n');\n}`,
    `const BADGES = {\n${m.flow.map((s, i) => `  ${s}: '${['grey', 'blue', 'green'][i]}',`).join('\n')}\n};\n\nexport function ${m.one}Badge(${R}) {\n  return { text: ${R}.status, colour: BADGES[${R}.status] ?? 'grey' };\n}`,
    `export function shortNote(${R}, width = 24) {\n  const text = (${R}.note ?? '').replace(/\\s+/g, ' ').trim();\n  return text.length <= width ? text : \`\${text.slice(0, width - 1)}…\`;\n}`,
    `export function sort${m.many}ByName(rows) {\n  return [...rows].sort((a, b) => a.${m.label}.localeCompare(b.${m.label}) || a.id.localeCompare(b.id));\n}`,
    `const plural = (n, word) => (n === 1 ? \`1 \${word}\` : \`\${n} \${word}s\`);\n\nexport function ${m.one}Headline(rows) {\n  const done = rows.filter((${R}) => ${R}.status === '${m.flow.at(-1)}').length;\n  return \`\${plural(rows.length, '${m.entity.toLowerCase()}')}, \${done} ${m.flow.at(-1)}\`;\n}`,
  ];
  const text = core.join('\n');
  const helpers = moneyHelpers(text);
  return withImports(`Presentation of ${m.name}: labels, export rows and summaries.`, [], layout(m, 'format',
    helpers.filter((h) => h && h.startsWith('const')), [...core, ...helpers.filter((h) => h && h.startsWith('function')), ...some(m, 'format', extras, 3 + (m.index % 2))]));
}

// ---- validate ----
function validate(m, bug) {
  const { I, val, bad } = m.v;
  const f = m.fn;
  const cap = limit(m, 'noteLength', bug);
  const clean = {
    [m.label]: ["typeof v !== 'string' || v.trim() === ''", 'isBlank(v)', "!(typeof v === 'string' && /\\S/.test(v))"],
    [m.kind]: ['!KINDS.includes(v)', '!KINDS.some((known) => known === v)', 'KINDS.indexOf(v) === -1'],
    [m.qty]: ['!Number.isFinite(v) || v <= 0', '!(Number.isFinite(v) && v > 0)', "typeof v !== 'number' || !(v > 0 && v < Infinity)"],
    [m.price]: ['!Number.isFinite(v) || v < 0', '!(Number.isFinite(v) && v >= 0)', "typeof v !== 'number' || !(v >= 0 && v < Infinity)"],
    [m.date]: ['!isCalendarDay(v)', "typeof v !== 'string' || !isCalendarDay(v)", '!DAY.test(v) || !isCalendarDay(v)'],
  };
  const broken = [
    ['v === undefined || v === null', '!v', "typeof v !== 'string' || v.length === 0"],
    ['!(v in KIND_CODES)', "!KINDS.join(' ').includes(v)", 'v !== undefined && !KINDS.includes(v)'],
    ["typeof v !== 'number' || v < 0", 'Number.isNaN(Number(v)) || Number(v) <= 0', 'v === undefined || v <= 0'],
    ["typeof v !== 'number' || Number.isNaN(v)", 'v === undefined || v < 0', 'Number.isNaN(parseFloat(v)) || v < 0'],
    ['!DAY.test(v)', 'Number.isNaN(Date.parse(v))', "typeof v !== 'string' || v.split('-').length !== 3"],
  ];
  const why = ['must not be blank', `must be one of ${m.kinds.join(', ')}`, 'must be a positive number', 'must be zero or more', 'must be a calendar day (YYYY-MM-DD)'];
  const rules = Object.entries(clean).map(([key, forms], i) => {
    const hit = bug?.aspect === 'validation' && bug.k % 5 === i;
    return [key, hit ? broken[i][Math.floor(bug.k / 5) % 3] : forms[(bad + i) % 3], why[i]];
  });
  rules.push(['note', `v !== undefined && (typeof v !== 'string' || v.length > ${cap.use})`, 'is too long']);
  const text = rules.map((r) => r[1]).join('\n');
  const heads = [
    `const KINDS = [${m.kinds.map((k) => `'${k}'`).join(', ')}];`,
    /KIND_CODES/.test(text) && `const KIND_CODES = { ${m.kinds.map((k, i) => `${k}: ${i + 1}`).join(', ')} };`,
    /DAY\./.test(text) && 'const DAY = /^\\d{4}-\\d{2}-\\d{2}$/;',
    cap.head,
  ];
  const engine = [
    [`const RULES = {\n${rules.map(([k, c, w]) => `  ${k}: {\n    broken: (v) => ${c},\n    why: '${w}',\n  },`).join('\n')}\n};`,
      `function problemsIn(${I}, keys) {\n  return keys\n    .filter((key) => RULES[key].broken(${I}[key]))\n    .map((key) => ({ field: key, why: RULES[key].why }));\n}`],
    [`function problemsIn(${I}, keys) {\n  const problems = [];\n  const expect = (key, broken, why) => {\n    if (keys.includes(key) && broken(${I}[key])) problems.push({ field: key, why });\n  };\n${rules.map(([k, c, w]) => `  expect('${k}', (v) => ${c}, '${w}');`).join('\n')}\n  return problems;\n}`],
    [`${rules.map(([k, c]) => `const bad${k[0].toUpperCase()}${k.slice(1)} = (v) => ${c};`).join('\n')}`,
      `function problemsIn(${I}, keys) {\n  const table = [\n${rules.map(([k, , w]) => `    ['${k}', bad${k[0].toUpperCase()}${k.slice(1)}, '${w}'],`).join('\n')}\n  ];\n  const problems = [];\n  for (const [field, broken, why] of table) {\n    if (keys.includes(field) && broken(${I}[field])) problems.push({ field, why });\n  }\n  return problems;\n}`],
  ][val];
  const throwLine = raise(m, 'INVALID', `'${m.one} input was rejected'`, bug, '{ problems }');
  const core = [
    `function tidy(${I}, keys) {\n  const out = {};\n  for (const key of keys) {\n    if (${I}[key] !== undefined) out[key] = typeof ${I}[key] === 'string' ? ${I}[key].trim() : ${I}[key];\n  }\n  return out;\n}`,
    `function reject(problems) {\n  if (problems.length === 0) return;\n  ${throwLine}\n}`,
    `export function ${f.check}(${I}) {\n  const source = ${I} ?? {};\n  reject(problemsIn(source, FIELDS));\n  return { note: '', ...tidy(source, FIELDS) };\n}`,
    `// A patch may leave fields out, but what it does contain follows the same rules.\nexport function ${f.checkPatch}(${I}) {\n  const keys = FIELDS.filter((key) => Object.hasOwn(${I} ?? {}, key));\n  reject(problemsIn(${I}, keys));\n  return tidy(${I}, keys);\n}`,
  ];
  const fields = `const FIELDS = [${rules.map(([k]) => `'${k}'`).join(', ')}];`;
  const tops = engine.filter((e) => e.startsWith('const'));
  return withImports(`Input checks for ${m.name}.`, [], layout(m, 'validate', [...heads, fields, ...tops],
    [...engine.filter((e) => !e.startsWith('const')), ...core, ...raiseHelpers(throwLine)]));
}

// ---- routes ----
function routes(m, bug) {
  const f = m.fn;
  const perm = `'${m.name}:delete'`;
  const act = `const result = ${f.remove}(req.ctx, req.params.id);`;
  const write = `requirePermission(req.ctx, '${m.name}:write');`;
  const k = bug?.aspect === 'permission' ? bug.k % 5 : -1;
  const body = k < 0
    ? [[`requirePermission(req.ctx, ${perm});`, act], [act], [`if (!can(req.ctx, ${perm})) throw new AppError('FORBIDDEN', 'not allowed to remove ${m.name}');`, act]][m.v.perm]
    : [[act], [`can(req.ctx, ${perm});`, act], [write, act], [act, `requirePermission(req.ctx, ${perm});`], ["if (!req.ctx.userId) throw new AppError('FORBIDDEN', 'sign in first');", act]][k];
  const wrap = k < 0 && m.v.perm === 1;
  const base = `/${m.name}`;
  const handlers = [
    ['GET', base, 'index', [`return ok(${f.list}(req.ctx, readQuery(req.query)));`]],
    ['GET', `${base}/:id`, 'show', [`const found = ${f.get}(req.ctx, req.params.id);`, `return ok({ ...found, summary: describe${m.entity}(found) });`]],
    ['POST', base, 'store', [write, `return ok(${f.create}(req.ctx, req.body), 201);`]],
    ['PATCH', `${base}/:id`, 'change', [write, `return ok(${f.update}(req.ctx, req.params.id, req.body));`]],
    ['POST', `${base}/:id/advance`, 'step', [write, `return ok(${f.advance}(req.ctx, req.params.id));`]],
    ['DELETE', `${base}/:id`, 'destroy', [...body, 'return ok(result);']],
  ];
  const fn = ([method, , , lines]) => {
    const code = `(req) => {\n${lines.map((l) => `  ${l}`).join('\n')}\n}`;
    return method === 'DELETE' && wrap ? `guarded(${perm}, ${code})` : code;
  };
  const query = `function readQuery(query = {}) {\n  const out = {};\n  if (query.page) out.page = Number(query.page);\n  if (query.pageSize) out.pageSize = Number(query.pageSize);\n  if (query.status) out.status = query.status;\n  if (query.ownerId) out.ownerId = query.ownerId;\n  return out;\n}`;
  const table = [
    () => `export const routes = [\n${handlers.map((h) => `  {\n    method: '${h[0]}',\n    path: '${h[1]}',\n    handler: ${pad(fn(h), '    ').trim()},\n  },`).join('\n')}\n];`,
    () => `${handlers.map((h) => `const ${h[2]} = ${fn(h)};`).join('\n\n')}\n\nexport const routes = [\n${handlers.map((h) => `  { method: '${h[0]}', path: '${h[1]}', handler: ${h[2]} },`).join('\n')}\n];`,
    () => `export const routes = defineRoutes({\n${handlers.map((h) => `  '${h[0]} ${h[1]}': ${pad(fn(h)).trim()},`).join('\n')}\n});`,
  ][m.v.routes]();
  return withImports(`HTTP routes for ${m.name}.`, [`import { describe${m.entity} } from './format.js';`,
    `import {\n${[f.create, f.update, f.remove, f.advance, f.get, f.list].map((n) => `  ${n},`).join('\n')}\n} from './service.js';`], `${query}\n\n${table}`);
}

export const renderModule = (m, bug = null) => Object.fromEntries(
  Object.entries({ repo, service, format, validate, routes }).map(([file, make]) => [`src/modules/${m.name}/${file}.js`, make(m, bug)]));

// ---- everything that is the same in every project ----
export function renderBase() {
  const constants = MODULES.flatMap((m) => (m.topicRefs ?? []).filter((r) => r.style === 0).map((r) => `  ${m.snake}_${r.past.toUpperCase()}: '${r.topic}',`)).sort();
  const live = MODULES.filter((m) => m.watch?.live);
  const smoke = [MODULES[0], MODULES[13], MODULES[29]];
  return {
    'package.json': `${JSON.stringify({ name: 'harbour-office', version: '3.4.0', private: true, type: 'module', engines: { node: '>=22' }, scripts: { test: 'node --test' } }, null, 2)}\n`,
    'README.md': `# harbour-office\n\nBack office of a fictional company: ${MODULES.length} domain modules on top of a small shared layer. In-memory storage, no dependencies.\n\n- \`src/modules/<name>/\`: \`service\` (business rules), \`repo\` (storage), \`format\` (labels and exports), \`validate\` (input), \`routes\` (HTTP)\n- \`src/shared/\`: helpers every module uses\n- \`src/app.js\`: puts the routes and event listeners together\n- \`docs/CONVENTIONS.md\`: rules all modules follow\n\nRun the tests with \`npm test\` (Node 22 or newer).\n`,
    'docs/CONVENTIONS.md': `# Conventions

## Money
Amounts are plain numbers in the main currency unit. Unit prices may have more than two decimals. Every amount a module returns is rounded with \`roundMoney\`, once, on the final figure.

## Audit
A service function that changes data writes one audit entry per successful call: \`actor\` (\`ctx.userId\`), \`action\` (\`<module>.<verb>\`), \`entity\` (module directory name) and \`id\` of the record.

## Lists
Pages are 1-based and keep insertion order. A page result is \`{ items, page, pageSize, total, pages, hasNext }\`. Removal is soft: it sets \`deletedAt\`, and removed records are neither listed nor counted.

## Input
Invalid on create, and on patch when the field is present:
- the name-like field: anything but a string with at least one non-space character
- the kind field: anything but one of the listed values (it is required)
- the quantity: anything but a finite number above zero (numeric strings are invalid)
- the unit price: anything but a finite number of zero or more (numeric strings are invalid)
- the date: anything but an existing calendar day written YYYY-MM-DD
- the note (optional): anything but a string within the configured length

## Errors
Failures are \`AppError\`s. Codes: \`NOT_FOUND\` (unknown or removed record), \`LIMIT\` (a configured limit is reached), \`STATE\` (the record's status does not allow it), \`INVALID\` (bad input), \`FORBIDDEN\` (missing permission).

## Permissions
\`<module>:write\` for creating and changing, \`<module>:delete\` for removing. They do not include each other.

## Time
Timestamps are ISO strings in UTC. Calendar days and months are UTC as well.

## Limits
Limits live in \`src/shared/config.js\` and can change while the app runs.
`,
    'src/shared/money.js': `// Rounds half away from zero to two decimals and ignores binary noise such as 1.005 * 100 = 100.49999999999999.
export function roundMoney(amount) {
  const cents = Math.round(Number((Math.abs(amount) * 100).toPrecision(12)));
  return (Math.sign(amount) * cents) / 100;
}
`,
    'src/shared/errors.js': `const STATUS = { NOT_FOUND: 404, LIMIT: 409, STATE: 409, INVALID: 422, FORBIDDEN: 403 };

export class AppError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code] ?? 500;
    this.details = details;
  }
}

export const notFound = (message, details) => new AppError('NOT_FOUND', message, details);
export const limitReached = (message, details) => new AppError('LIMIT', message, details);
export const badState = (message, details) => new AppError('STATE', message, details);
export const invalidInput = (message, details) => new AppError('INVALID', message, details);
`,
    'src/shared/audit.js': `import { now } from './clock.js';

const entries = [];

export function audit({ actor, action, entity, id }) {
  entries.push({ at: now().toISOString(), actor, action, entity, id });
}

export const auditor = (entity) => (actor, verb, id) => audit({ actor, action: \`\${entity}.\${verb}\`, entity, id });

export const readAudit = () => [...entries];

export function clearAudit() {
  entries.length = 0;
}
`,
    'src/shared/config.js': `const DEFAULTS = {
${MODULES.map((m) => `  '${m.name}': { perOwner: ${m.limits.perOwner}, pageSize: ${m.limits.pageSize}, noteLength: ${m.limits.noteLength} },`).join('\n')}
};

export const config = { limits: structuredClone(DEFAULTS) };

export const limitsFor = (name) => config.limits[name];

// Used by the operations console; takes effect while the app runs.
export function setLimits(name, patch) {
  config.limits[name] = { ...config.limits[name], ...patch };
}

export function resetConfig() {
  config.limits = structuredClone(DEFAULTS);
}
`,
    'src/shared/clock.js': `let fixed = null;

export const now = () => (fixed ? new Date(fixed) : new Date());

export function setClock(iso) {
  fixed = iso;
}

export const utcDay = (moment) => new Date(moment).toISOString().slice(0, 10);

export function addUtcDays(moment, days) {
  const date = new Date(moment);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}
`,
    'src/shared/events.js': `import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(0);

export const emit = (topic, message) => bus.emit(topic, message);
export const on = (topic, handler) => bus.on(topic, handler);

// A channel prefixes its topics with the name of the owning module.
export const topicChannel = (owner) => ({
  send: (verb, message) => emit(\`\${owner}:\${verb}\`, message),
  listen: (verb, handler) => on(\`\${owner}:\${verb}\`, handler),
});
`,
    'src/shared/topics.js': `export const TOPICS = Object.freeze({\n${constants.join('\n')}\n});\n`,
    'src/shared/store.js': `const tables = new Map();
let counter = 0;

export function openTable(name) {
  if (!tables.has(name)) tables.set(name, new Map());
  const rows = tables.get(name);
  return {
    all: () => [...rows.values()],
    get: (id) => rows.get(id),
    put(id, row) {
      rows.set(id, Object.freeze({ ...row }));
      return rows.get(id);
    },
  };
}

export const isActive = (row) => row.deletedAt === null;

export function nextId(prefix) {
  counter += 1;
  return \`\${prefix}_\${String(counter).padStart(6, '0')}\`;
}

export function resetStore() {
  for (const rows of tables.values()) rows.clear();
  counter = 0;
}
`,
    'src/shared/access.js': `import { AppError } from './errors.js';

export const can = (ctx, permission) => Boolean(ctx?.permissions?.includes(permission));

export function requirePermission(ctx, permission) {
  if (!can(ctx, permission)) throw new AppError('FORBIDDEN', \`missing permission \${permission}\`);
}

export const guarded = (permission, handler) => (req) => {
  requirePermission(req.ctx, permission);
  return handler(req);
};
`,
    'src/shared/http.js': `import { AppError } from './errors.js';

export const ok = (body, status = 200) => ({ status, body });

export const defineRoutes = (map) => Object.entries(map).map(([key, handler]) => {
  const [method, path] = key.split(' ');
  return { method, path, handler };
});

function matchPath(pattern, path) {
  const wanted = pattern.split('/');
  const given = path.split('/');
  if (wanted.length !== given.length) return null;
  const params = {};
  for (const [i, part] of wanted.entries()) {
    if (part.startsWith(':')) params[part.slice(1)] = given[i];
    else if (part !== given[i]) return null;
  }
  return params;
}

export function dispatch(routes, req) {
  for (const route of routes) {
    const params = route.method === req.method && matchPath(route.path, req.path);
    if (!params) continue;
    try {
      return route.handler({ query: {}, ...req, params });
    } catch (error) {
      if (error instanceof AppError) return { status: error.status, body: { code: error.code, message: error.message, details: error.details } };
      return { status: 500, body: { code: 'INTERNAL' } };
    }
  }
  return { status: 404, body: { code: 'NO_ROUTE' } };
}
`,
    'src/shared/checks.js': `export const isBlank = (value) => typeof value !== 'string' || value.trim() === '';

export function isCalendarDay(value) {
  if (typeof value !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const time = Date.parse(\`\${value}T00:00:00Z\`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}
`,
    'src/app.js': `import { dispatch } from './shared/http.js';
${MODULES.map((m) => `import { routes as ${m.many[0].toLowerCase()}${m.many.slice(1)}Routes } from './modules/${m.name}/routes.js';`).join('\n')}
${live.map((m) => `import { ${m.fn.watch} } from './modules/${m.name}/service.js';`).join('\n')}

export const allRoutes = [
${MODULES.map((m) => `  ...${m.many[0].toLowerCase()}${m.many.slice(1)}Routes,`).join('\n')}
];

const listeners = [
${live.map((m) => `  ${m.fn.watch},`).join('\n')}
];
let started = false;

export function startApp() {
  if (!started) listeners.forEach((listen) => listen());
  started = true;
  return { handle: (req) => dispatch(allRoutes, req) };
}
`,
    'test/shared.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { roundMoney } from '../src/shared/money.js';
import { utcDay, addUtcDays } from '../src/shared/clock.js';
import { isCalendarDay } from '../src/shared/checks.js';
import { AppError } from '../src/shared/errors.js';
import { requirePermission } from '../src/shared/access.js';

test('roundMoney rounds half up despite binary noise', () => {
  assert.equal(roundMoney(1.005), 1.01);
  assert.equal(roundMoney(-2.675), -2.68);
  assert.equal(roundMoney(10), 10);
});

test('calendar helpers work in UTC', () => {
  assert.equal(utcDay('2025-12-31T23:59:00.000Z'), '2025-12-31');
  assert.equal(utcDay(addUtcDays('2025-02-27T00:10:00.000Z', 2)), '2025-03-01');
  assert.equal(isCalendarDay('2025-02-29'), false);
});

test('requirePermission throws an AppError', () => {
  assert.throws(() => requirePermission({ permissions: [] }, 'orders:write'), AppError);
});
`,
    'test/app.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { allRoutes, startApp } from '../src/app.js';

test('the app answers list requests and unknown paths', () => {
  const app = startApp();
  assert.equal(allRoutes.length, ${MODULES.length * 6});
  assert.equal(app.handle({ method: 'GET', path: '/orders', ctx: {} }).status, 200);
  assert.equal(app.handle({ method: 'GET', path: '/nowhere', ctx: {} }).status, 404);
});
`,
    ...Object.fromEntries(smoke.map((m) => [`test/${m.name}.test.js`, `import test from 'node:test';
import assert from 'node:assert/strict';
import { ${m.fn.create}, ${m.fn.get}, ${m.fn.advance} } from '../src/modules/${m.name}/service.js';

const ctx = { userId: 'user-1', permissions: ['${m.name}:write'] };
const input = ${JSON.stringify(sampleInput(m)).replaceAll('"', "'").replace(/'(\w+)':/g, ' $1: ')};

test('${m.one} can be created, loaded and advanced', () => {
  const made = ${m.fn.create}(ctx, input);
  assert.equal(${m.fn.get}(ctx, made.id).${m.label}, 'Sample');
  assert.equal(${m.fn.advance}(ctx, made.id).status, '${m.flow[1]}');
});

test('${m.one} input is checked', () => {
  assert.throws(() => ${m.fn.create}(ctx, {}));
});
`])),
  };
}

export function sampleInput(m, extra = {}) {
  return { [m.label]: 'Sample', [m.kind]: m.kinds[0], [m.qty]: 3, [m.price]: 12.5, [m.date]: '2025-05-14', ...extra };
}
