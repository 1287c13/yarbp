export const LAYOUT = Object.freeze({
  visualIndent:        18.0,

  // Единый отступ контента от рамки пула и от линии-разделителя дорожки: слева,
  // справа, сверху и снизу — одно и то же число (сейчас равен `visualIndent`).
  // Отдельной константой, а не `visualIndent` по месту: раньше отступ пула
  // считался одной формулой, дорожки нарезались по фактическим координатам
  // узлов, а прижатие end-событий вообще сдвигало фигуры к правой границе — и
  // четыре отступа получались разными.
  //
  // Отступ НЕ удваивается между дорожками: разделитель стоит на равном
  // расстоянии от контента обеих, поэтому зазор между содержимым соседних
  // дорожек — `2 * contentPadding` (по одному отступу с каждой стороны), а не
  // два отступа на одну дорожку.
  contentPadding:      18.0,

  // Горизонтальный зазор между содержимым соседних колонок. Раньше он был равен
  // `2 * visualIndent` (36) — столько же, сколько между дорожками, — хотя по
  // вертикали фигуры стоят вдвое плотнее (`visualIndent`, 18): схема выглядела
  // растянутой по X. 24 px — это 12 px на вертикальный отрезок трассы между
  // колонками: стрелка не липнет к фигуре и не задевает её подпись, а подпись
  // потока по-прежнему резервирует своё место (`spreadForFlowLabels`).
  // Зазор держит `compactDeadColumns`: пустая полоса шире `columnGap` сжимается
  // ровно до него. Клетки с широким контентом (рамка подписи, артефакт сбоку)
  // дают зазор больше — константа это минимальный шаг, а не жёсткая сетка.
  columnGap:           24.0,

  poolElemShift:       30.0,
  gatewayGap:          25.0,

  boundaryRightShift:  12.5,
  boundaryBottomOffset: 18,
  boundarySize:        36,

  poolStackGap:        50.0,

  dataObjectAbove:     30.0,
  dataObjectWidth:     36,
  dataObjectHeight:    50,
  dataObjectGap:       12.0,
  dataObjectEntryCorridor: 10.0,
  artifactLabelSpace:  20.0,
  artifactLabelGap:    2.0,
  groupPadding:        26.0,

  dataStoreBelow:      30.0,
  dataStoreWidth:      50,
  dataStoreHeight:     50,

  textAnnotationAbove: 32.0,
  textAnnotationWidth: 100,
  textAnnotationHeight: 30,
  textAnnotationMaxWidth: 240,
  textAnnotationLineHeight: 15,
  textAnnotationPaddingX: 10,
  textAnnotationPaddingY: 8,

  // Поля развёрнутой рамки подпроцесса. Верх/бока — константа; низ зависит от
  // того, есть ли у подпроцесса маркер-иконка (цикл, кратность, компенсация,
  // ад-хок), см. `subProcessBottomPad` в раскладке.
  //
  // 20 — это ровно полоса маркера: bpmn.io рисует глиф по центру низа фигуры,
  // в полосе `height − 20 … height − 7` (`MARKER_LOOP`/`MARKER_PARALLEL`/
  // `MARKER_SEQUENTIAL`/`MARKER_COMPENSATION`/`MARKER_ADHOC` в `vendor/bpmn-js`).
  // Подпроцессу без маркера эта полоса не нужна — там низ равен верхнему полю
  // (10), иначе рамка держала внизу пустой воздух на иконку, которой нет.
  subProcessPaddingTop:    10,
  subProcessPaddingBottom: 20,
  subProcessPaddingLeft:   10,
  subProcessPaddingRight:  10,

  edgeLabelOffsetX: 14,
  edgeLabelOffsetY: 8,

  // Подпись события рисуется ПОД кружком (так её ставит bpmn.io по умолчанию).
  // Она — часть контента: резерв под неё входит в высоту ряда, габарит дорожки и
  // пула, иначе текст «Заявка отклонена» ложится на линию-разделитель дорожки.
  eventLabelGap:      6,
  eventLabelMaxWidth: 140,

  // Предел сдвига подписи события от центра кружка. Подпись, которой мешает
  // сосед по ряду или рамка контейнера, смещается не больше чем на это
  // расстояние; остальное делает `spreadForEventLabels` — двигает столбец,
  // чтобы текст остался по центру (`проверка №13`, допуск 5 px). Пока сдвиг не
  // ограничивался, подпись «Поездка собрана» уезжала за рамку подпроцесса, а
  // «Готово» — на 19 px вбок от своего кружка.
  eventLabelMaxShift: 5.0,

  // Подписи потоков: длинный текст переносим, а не растягиваем схему вширь.
  // `edgeLabelMaxWidth` — предел плашки, `edgeLabelGap` — зазор до линии,
  // `edgeLabelGapX` — минимальный запас слева/справа в промежутке между фигурами.
  edgeLabelMaxWidth:      140,
  edgeLabelPaddingX:      4,
  edgeLabelPaddingY:      2,
  edgeLabelGap:           6,
  edgeLabelGapX:          10,
  labelLineHeight:        15,

  gatewayLabelMaxWidth:   120,
  gatewayLabelAbove:      3,

  // Полоса под повёрнутое имя дорожки (роль): bpmn.io рисует его слева внутри
  // дорожки, поэтому контент процесс с дорожками начинается на эту полосу
  // правее. Глобальный `contentPadding` не трогаем.
  laneLabelWidth:         30,
});