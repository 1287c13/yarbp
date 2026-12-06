# `tests/perf`

Замеры пайплайна и стартового экрана, защита от регрессий. Набор входит в
`run_all.py`.

## Что меряется

- **`pipeline.html`** — синхронный `updateViews` по шагам: лексер → AST →
  подсветка → вставка в слой. Документы `paths` (~1045 строк) и `json` (304),
  по 10 прогонов. Сравнивается **минимум**: медиана на общей машине гуляет на
  ±20 %, минимум — чистое время без планировщика. Запуск без
  `--virtual-time-budget`: виртуальное время замораживает `performance.now()`.
- **`perf.html`** — startup настоящего `src/index.html` в iframe: navigation
  timing и ресурсы первого экрана. Граница «первый экран / фон» — метка
  `data-flavor-prefetch-start`, а не `load`.

## Baseline

`baseline.json` снят тем же стендом на `abe2b3c`. Прогон падает, если минимум
`paths` вырос больше чем на 20 % (и не меньше чем на 5 мс — иначе шум на
быстром документе выглядел бы провалом). Обновлять осознанно:

```powershell
python tests/perf/run_tests.py --update-baseline --ref <commit>
```

## Запуск

```powershell
python tests/perf/run_tests.py
```

Цифры headless-стенда шумные; для абсолютных выводов нужен реальный Chrome и
DevTools Performance. Для сравнения «до/после» стенд годится.
