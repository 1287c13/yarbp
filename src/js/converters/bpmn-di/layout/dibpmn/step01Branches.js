// Шаг 1 порта: ветки и шаги (обход в ширину) — `outgoing`, `incoming`,
// `structure_elements`, `link_pairs`, `boundary_children`, `_root_elements`,
// `assign_branches`, `assign_steps` исходника.

/** Цели исходящих связей в порядке `<outgoing>` элемента. */
export function outgoing(diagram, eid) {
  const node = diagram.nodes.get(eid);
  return (node.outgoing || [])
    .filter(fid => diagram.flows.has(fid))
    .map(fid => diagram.flows.get(fid).target);
}

/** Источники входящих связей в порядке `<incoming>` элемента. */
export function incoming(diagram, eid) {
  const node = diagram.nodes.get(eid);
  return (node.incoming || [])
    .filter(fid => diagram.flows.has(fid))
    .map(fid => diagram.flows.get(fid).source);
}

/**
 * Элементы структуры: процесс (`spId` — id процесса) или подпроцесс `spId`.
 * Порядок — порядок объявления (узлы подпроцесса сюда не попадают: у них
 * другой `parent`, это отдельная структура).
 */
export function structureElements(diagram, spId) {
  let id = spId;
  if (id === null || id === undefined) id = diagram.processes[0];
  const isProcess = diagram.processes.includes(id);
  const out = [];
  for (const eid of diagram.nodeOrder) {
    const node = diagram.nodes.get(eid);
    if (isProcess) {
      if (node.parent === null && node.process === id) out.push(eid);
    } else if (node.parent === id) {
      out.push(eid);
    }
  }
  return out;
}

/** Пары link-событий структуры по имени `linkEventDefinition`: throw → catch. */
export function linkPairs(diagram, elems) {
  const throws = new Map();
  const catches = new Map();
  for (const eid of elems) {
    const node = diagram.nodes.get(eid);
    const name = node.link;
    if (!name) continue;
    if (node.tag === 'intermediateThrowEvent') {
      if (!throws.has(name)) throws.set(name, eid);
    } else if (node.tag === 'intermediateCatchEvent') {
      if (!catches.has(name)) catches.set(name, eid);
    }
  }
  const out = new Map();
  for (const [ name, throwId ] of throws) {
    if (catches.has(name)) out.set(throwId, catches.get(name));
  }
  return out;
}

/** Граничные события, прикреплённые к элементу `eid` (`attachedToRef`). */
export function boundaryChildren(diagram, eid, elems) {
  return elems.filter(e => {
    const node = diagram.nodes.get(e);
    return node.tag === 'boundaryEvent' && node.attached === eid;
  });
}

/**
 * Корни обхода шага 1 — элементы без входящих связей. Не корни: boundary
 * (ветка хозяина) и link catch с парой (продолжение link throw).
 */
export function rootElements(diagram, elems) {
  const pairs = linkPairs(diagram, elems);
  const caught = new Set(pairs.values());
  const hosts = new Set(elems);
  const out = [];
  for (const eid of elems) {
    const node = diagram.nodes.get(eid);
    if (node.tag === 'boundaryEvent' && hosts.has(node.attached)) continue;
    if (caught.has(eid)) continue;
    if (incoming(diagram, eid).length) continue;
    out.push(eid);
  }
  return out;
}

/**
 * Ветки — обход со стеком (LIFO). Первая исходящая связь продолжает ветку
 * элемента, остальные откладываются в стек; link throw → link catch —
 * продолжение ветки; граничное событие — отложенная ветка своего хозяина.
 */
export function assignBranches(diagram, elems) {
  const pairs = linkPairs(diagram, elems);
  const branch = new Map();
  const stack = [];

  const walk = (start, num) => {
    let cur = start;
    for (;;) {
      let tg = outgoing(diagram, cur);
      if (pairs.has(cur)) tg = tg.concat([ pairs.get(cur) ]);
      for (const t of tg.slice(1)) stack.push(t);
      for (const b of boundaryChildren(diagram, cur, elems)) stack.push(b);
      if (!tg.length) return;
      const nxt = tg[0];
      if (!branch.has(nxt)) branch.set(nxt, num);
      cur = nxt;
    }
  };

  let counter = 0;
  for (const s of rootElements(diagram, elems)) {
    if (!branch.has(s)) {
      counter += 1;
      branch.set(s, counter);
      walk(s, counter);
    }
    while (stack.length) {
      const x = stack.pop();
      if (!branch.has(x)) {
        counter += 1;
        branch.set(x, counter);
        walk(x, counter);
      }
    }
  }
  return branch;
}

/**
 * Шаги — волна в ширину, слияние ждёт все входы; корни — шаг 1, шаг элемента
 * — 1 + максимум по входам. Виртуальные входы: link catch — его link throw,
 * boundary — его хозяин.
 */
export function assignSteps(diagram, elems) {
  const pairs = linkPairs(diagram, elems);
  const back = new Map();
  for (const [ t, c ] of pairs) back.set(c, t);

  const sources = (e) => {
    let src = incoming(diagram, e);
    if (back.has(e)) src = src.concat([ back.get(e) ]);
    const host = diagram.nodes.get(e).attached;
    if (host) src = src.concat([ host ]);
    return src;
  };
  const targets = (e) => {
    let tg = outgoing(diagram, e);
    if (pairs.has(e)) tg = tg.concat([ pairs.get(e) ]);
    return tg.concat(boundaryChildren(diagram, e, elems));
  };

  const step = new Map();
  let wave = rootElements(diagram, elems).slice();
  let delayed = [];
  let k = 1;
  while (wave.length) {
    const nextWave = [];
    for (const e of wave) {
      if (step.has(e)) continue;
      const src = sources(e);
      if (src.length < 2) {                      // старт или обычное продолжение
        step.set(e, k);
        for (const t of targets(e)) nextWave.push(t);
      } else if (!delayed.includes(e)) {         // слияние — ждём все входы
        delayed.push(e);
      }
    }
    for (const e of delayed.slice()) {            // в порядке добавления
      if (step.has(e)) {
        delayed = delayed.filter(x => x !== e);
        continue;
      }
      const src = sources(e);
      if (src.every(s => step.has(s)) &&
          !src.some(s => step.get(s) === k)) {
        step.set(e, k);
        for (const t of targets(e)) nextWave.push(t);
        delayed = delayed.filter(x => x !== e);
      }
    }
    wave = nextWave;
    k += 1;
  }
  return step;
}
