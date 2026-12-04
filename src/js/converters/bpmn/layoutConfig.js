export const LAYOUT = Object.freeze({
  visualIndent:        18.0,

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

  endEventRightMargin: 12.5,

  subProcessPaddingTop:    10,
  subProcessPaddingBottom: 20,
  subProcessPaddingLeft:   10,
  subProcessPaddingRight:  10,

  edgeLabelOffsetX: 14,
  edgeLabelOffsetY: 8,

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
  gatewayLabelAbove:      8,
});