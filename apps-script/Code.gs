// ============================================================
// Code.gs — Клиометр v2
// ============================================================

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Клиометр')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ---- Чтение Google Таблицы ----

function getSheetData(url) {
  try {
    const id = extractSheetId(url);
    const csvUrl = 'https://docs.google.com/spreadsheets/d/' + id + '/export?format=csv';
    const resp = UrlFetchApp.fetch(csvUrl, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) {
      return { ok: false, error: 'Таблица недоступна. Убедись, что открыт доступ «Всем по ссылке».' };
    }
    const rows = parseCSV(resp.getContentText('UTF-8'));
    if (rows.length < 2) return { ok: false, error: 'Таблица пустая или содержит только заголовки.' };
    return { ok: true, columns: rows[0], data: rows.slice(1), rowCount: rows.length - 1 };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function extractSheetId(url) {
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!m) throw new Error('Не удалось распознать ссылку. Вставь полный URL Google Таблицы.');
  return m[1];
}

function parseCSV(text) {
  const rows = [];
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    const row = [];
    let cell = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { inQ = !inQ; }
      else if (c === ',' && !inQ) { row.push(cell.trim()); cell = ''; }
      else { cell += c; }
    }
    row.push(cell.trim());
    rows.push(row);
  }
  return rows;
}

// ---- Расчёт статистики ----

function calculateStats(sheetData, colIdx, scale, selectedStats) {
  try {
    const colName = sheetData.columns[colIdx];
    const raw = sheetData.data.map(function(r) { return r[colIdx] || ''; });

    const indexed = [];
    raw.forEach(function(v, i) {
      const n = parseFloat(v.replace(',', '.'));
      if (!isNaN(n)) indexed.push({ value: n, row: i + 1 });
    });

    const n = indexed.length;
    if (n === 0) return { ok: false, error: 'В столбце нет числовых значений.' };

    const missing = raw.length - n;
    const nums = indexed.map(function(d) { return d.value; });
    const sorted = nums.slice().sort(function(a, b) { return a - b; });

    const freqMap = {};
    nums.forEach(function(v) { freqMap[v] = (freqMap[v] || 0) + 1; });
    const freqTable = Object.keys(freqMap)
      .map(function(v) { return { value: +v, count: freqMap[v], pct: +(freqMap[v] / n * 100).toFixed(1) }; })
      .sort(function(a, b) { return a.value - b.value; });

    const maxFreq = Math.max.apply(null, Object.values(freqMap));
    const mode = Object.keys(freqMap).filter(function(v) { return freqMap[v] === maxFreq; }).map(Number);

    const stats = {
      ok: true, colName: colName, scale: scale, n: n, missing: missing,
      freqTable: freqTable, mode: mode,
      sortedValues: sorted,
      indexedValues: indexed,
      selected: selectedStats || {}
    };

    if (scale !== 'nominal') {
      stats.min = sorted[0];
      stats.max = sorted[n - 1];
      stats.median = pct(sorted, 50);
    }

    if (scale === 'interval' || scale === 'absolute') {
      const mean = nums.reduce(function(s, v) { return s + v; }, 0) / n;
      const variance = nums.reduce(function(s, v) { return s + Math.pow(v - mean, 2); }, 0) / n;
      const sd = Math.sqrt(variance);
      const q1 = pct(sorted, 25);
      const q3 = pct(sorted, 75);
      const iqr = q3 - q1;

      stats.range = +(stats.max - stats.min).toFixed(2);
      stats.mean = +mean.toFixed(2);
      stats.variance = +variance.toFixed(2);
      stats.sd = +sd.toFixed(2);
      stats.q1 = q1;
      stats.q3 = q3;
      stats.iqr = +iqr.toFixed(2);

      const mildLow = q1 - 1.5 * iqr, mildHigh = q3 + 1.5 * iqr;
      const extremeLow = q1 - 3 * iqr, extremeHigh = q3 + 3 * iqr;
      const mildOutliers = [], extremeOutliers = [];
      indexed.forEach(function(d) {
        if (d.value < extremeLow || d.value > extremeHigh) {
          extremeOutliers.push({ value: d.value, row: d.row });
        } else if (d.value < mildLow || d.value > mildHigh) {
          mildOutliers.push({ value: d.value, row: d.row });
        }
      });
      stats.outliers = { mild: mildOutliers, extreme: extremeOutliers };
      stats.whiskerLow = mildLow;
      stats.whiskerHigh = mildHigh;

      stats.normality = {};
      if (selectedStats && selectedStats.normSW && n >= 3 && n <= 50) {
        stats.normality.sw = shapiroWilk(sorted);
      }
      if (selectedStats && selectedStats.normKS && n >= 8) {
        stats.normality.ks = kolmogorovSmirnov(sorted, stats.mean, stats.sd);
      }
    }

    return stats;
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function pct(sorted, p) {
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return +(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)).toFixed(2);
}

// ---- Критерий Шапиро–Уилка ----

function shapiroWilk(sorted) {
  const n = sorted.length;
  if (n < 3 || n > 50) return null;
  const mean = sorted.reduce(function(s, v) { return s + v; }, 0) / n;
  const ss = sorted.reduce(function(s, v) { return s + Math.pow(v - mean, 2); }, 0);
  if (ss === 0) return { W: 1, p: 1, normal: true };
  const m = [];
  for (let i = 1; i <= n; i++) m.push(normalQuantile((i - 0.375) / (n + 0.25)));
  const mss = m.reduce(function(s, v) { return s + v * v; }, 0);
  const mNorm = m.map(function(v) { return v / Math.sqrt(mss); });
  const k = Math.floor(n / 2);
  let b = 0;
  for (let i = 0; i < k; i++) b += mNorm[n - 1 - i] * (sorted[n - 1 - i] - sorted[i]);
  const W = Math.min(1, (b * b) / ss);
  const lnW = Math.log(1 - W + 1e-10);
  let mu, sigma;
  if (n <= 11) {
    mu = -0.37542 + 0.43997 * Math.log(n);
    sigma = Math.exp(0.64 - 0.97 * Math.log(n));
  } else {
    const ln = Math.log(n);
    mu = 0.0038915 * Math.pow(ln, 3) - 0.083751 * Math.pow(ln, 2) - 0.31082 * ln - 1.5861;
    sigma = Math.exp(0.1721 * Math.pow(ln, 2) - 0.082676 * ln - 0.48488);
  }
  const z = (lnW - mu) / (sigma || 1);
  const p = Math.max(0.001, Math.min(0.999, 1 - normalCDF(z)));
  return { W: +W.toFixed(4), p: +p.toFixed(3), normal: p > 0.05 };
}

// ---- Критерий Колмогорова–Смирнова ----

function kolmogorovSmirnov(sorted, mean, sd) {
  const n = sorted.length;
  let D = 0;
  for (let i = 0; i < n; i++) {
    const theor = normalCDF((sorted[i] - mean) / (sd || 1));
    D = Math.max(D, Math.abs((i + 1) / n - theor), Math.abs(theor - i / n));
  }
  const p = ksPValue(D, n);
  const critical = 1.36 / Math.sqrt(n);
  return { D: +D.toFixed(4), p: +p.toFixed(3), critical: +critical.toFixed(4), normal: p > 0.05 };
}

function ksPValue(D, n) {
  const z = D * (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n));
  if (z < 0.27) return 1.0;
  if (z > 3.1) return 0.001;
  let sum = 0;
  for (let k = 1; k <= 50; k++) sum += Math.pow(-1, k - 1) * Math.exp(-2 * k * k * z * z);
  return Math.min(1, Math.max(0.001, 2 * sum));
}

// ---- Базовая математика ----

function normalCDF(z) {
  const a1=0.254829592, a2=-0.284496736, a3=1.421413741, a4=-1.453152027, a5=1.061405429, p=0.3275911;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z);
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5*t+a4)*t)+a3)*t+a2)*t+a1)*t*Math.exp(-x*x);
  return 0.5 * (1 + sign * y);
}

function normalQuantile(p) {
  if (p <= 0) return -8; if (p >= 1) return 8;
  const c0=2.515517, c1=0.802853, c2=0.010328, d1=1.432788, d2=0.189269, d3=0.001308;
  const sign = p < 0.5 ? -1 : 1;
  const q = p < 0.5 ? p : 1 - p;
  const t = Math.sqrt(-2 * Math.log(q));
  return sign * (t - (c0 + c1*t + c2*t*t) / (1 + d1*t + d2*t*t + d3*t*t*t));
}

function lgammaGS(x) {
  var c=[76.18009172947146,-86.50532032941677,24.01409824083091,-1.231739572450155,0.1208650973866179e-2,-0.5395239384953e-5];
  var y=x, tmp=x+5.5, ser=1.000000000190015;
  tmp -= (x+0.5)*Math.log(tmp);
  for (var j=0; j<6; j++) ser += c[j]/(++y);
  return -tmp + Math.log(2.5066282746310005*ser/x);
}

function regularizedGammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    var ap = a, del = 1/a, sum = del;
    for (var n = 1; n <= 200; n++) {
      ap++; del *= x/ap; sum += del;
      if (Math.abs(del) < Math.abs(sum)*3e-7) break;
    }
    return Math.min(1, sum * Math.exp(-x + a*Math.log(x) - lgammaGS(a)));
  } else {
    var b = x+1-a, c = 1/1e-30, d = 1/b, h = d;
    for (var i = 1; i <= 200; i++) {
      var an = -i*(i-a);
      b += 2;
      d = an*d+b; if(Math.abs(d)<1e-30) d=1e-30;
      c = b+an/c; if(Math.abs(c)<1e-30) c=1e-30;
      d = 1/d; var del2 = d*c; h *= del2;
      if(Math.abs(del2-1)<3e-7) break;
    }
    return Math.max(0, 1 - Math.exp(-x+a*Math.log(x)-lgammaGS(a))*h);
  }
}

function chiSquarePValue(chi2, df) {
  if (chi2 <= 0) return 1;
  return Math.max(0.0001, Math.min(1, 1 - regularizedGammaP(df/2, chi2/2)));
}

function fDistPValue(F, df1, df2) {
  var x = df2 / (df2 + df1 * F);
  return Math.max(0.0001, Math.min(1, betaIncGS(df2/2, df1/2, x)));
}

// ---- Папка для экспорта ----

var ROOT_FOLDER_ID = '1XOl2xUbpxFfZMasFSqbNh0_lMgKDvNhN';

function getDateFolder() {
  var today = new Date();
  var day   = String(today.getDate()).padStart(2, '0');
  var month = String(today.getMonth() + 1).padStart(2, '0');
  var year  = today.getFullYear();
  var name  = day + '.' + month + '.' + year;

  var root = DriveApp.getFolderById(ROOT_FOLDER_ID);
  var sub  = root.getFoldersByName(name);
  return sub.hasNext() ? sub.next() : root.createFolder(name);
}

// ---- Экспорт в Word — все накопленные результаты ----

function exportAllToDoc(surname, results) {
  try {
    var docName = 'Клиометр' + (surname && surname.trim() ? ' — ' + surname.trim() : '');
    var doc = DocumentApp.create(docName);
    var body = doc.getBody();

    body.appendParagraph('Результаты статистического анализа')
      .setHeading(DocumentApp.ParagraphHeading.HEADING1)
      .setAlignment(DocumentApp.HorizontalAlignment.CENTER);
    if (surname && surname.trim()) {
      body.appendParagraph('Студент: ' + surname.trim());
    }

    for (var i = 0; i < results.length; i++) {
      body.appendHorizontalRule();
      var r = results[i];
      if (r.type === 'descriptive')      addDescToDoc(body, r);
      else if (r.type === 'correlation') addCorrToDoc(body, r);
      else if (r.type === 'groupComparison') addGCToDoc(body, r);
    }

    try { doc.saveAndClose(); } catch(se) { return { ok: false, error: 'Ошибка сохранения: ' + se.message }; }

    var docId = doc.getId();
    var exportUrl = 'https://docs.google.com/document/d/' + docId + '/export?format=docx';
    var viewUrl   = 'https://docs.google.com/document/d/' + docId + '/view';

    var warning = null;
    try {
      var file = DriveApp.getFileById(docId);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      try {
        file.moveTo(getDateFolder());
      } catch(de) {
        warning = 'Не удалось переместить в папку: ' + de.message;
      }
    } catch(fe) {
      warning = 'Не удалось применить настройки доступа: ' + fe.message;
    }
    return { ok: true, exportUrl: exportUrl, viewUrl: viewUrl, warning: warning };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

function addDescToDoc(body, r) {
  var scaleLabels = { nominal: 'Номинальная', ordinal: 'Порядковая', interval: 'Интервальная', absolute: 'Абсолютная (отношений)' };
  var stats = r.stats;
  body.appendParagraph('ОПИСАТЕЛЬНАЯ СТАТИСТИКА').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  body.appendParagraph('Переменная: ' + stats.colName + '   Шкала: ' + (scaleLabels[stats.scale] || stats.scale) + '   N = ' + stats.n);

  if (r.hypothesis && r.hypothesis.trim()) {
    body.appendParagraph('Гипотеза').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.hypothesis.trim());
  }

  if (r.tableNum && r.tableNum.trim()) {
    body.appendParagraph(r.tableNum.trim()).setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
  }
  if (r.tableTitle && r.tableTitle.trim()) {
    body.appendParagraph(r.tableTitle.trim()).setAlignment(DocumentApp.HorizontalAlignment.CENTER);
  }

  var tbl = body.appendTable(buildTableRows(stats));
  tbl.getRow(0).editAsText().setBold(true);
  for (var c = 0; c < tbl.getRow(0).getNumCells(); c++) {
    tbl.getRow(0).getCell(c).setBackgroundColor('#F0E8D8');
  }
  if (r.tableNote && r.tableNote.trim()) {
    var np = body.appendParagraph('* ' + r.tableNote.trim());
    np.setAlignment(DocumentApp.HorizontalAlignment.LEFT);
    np.editAsText().setFontFamily('Times New Roman').setFontSize(10);
  }

  if (r.chartBase64) {
    var img = body.appendImage(Utilities.newBlob(Utilities.base64Decode(r.chartBase64), 'image/jpeg', 'chart.jpg'));
    img.setWidth(400);
    if (r.chartTitle && r.chartTitle.trim()) {
      body.appendParagraph(r.chartTitle.trim())
        .setAlignment(DocumentApp.HorizontalAlignment.CENTER)
        .editAsText().setItalic(true);
    }
  }

  if (stats.normality && (stats.normality.sw || stats.normality.ks)) {
    body.appendParagraph('Проверка нормальности').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(buildNormalityText(stats));
  }

  if (r.studentAnalysis && r.studentAnalysis.trim()) {
    body.appendParagraph('Анализ данных').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentAnalysis.trim());
  }
  if (r.studentConclusion && r.studentConclusion.trim()) {
    body.appendParagraph('Статистический вывод').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentConclusion.trim());
  }
  if (r.studentInterpretation && r.studentInterpretation.trim()) {
    body.appendParagraph('Содержательная интерпретация').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentInterpretation.trim());
  }
}

function addCorrToDoc(body, r) {
  body.appendParagraph('КОРРЕЛЯЦИОННЫЙ АНАЛИЗ').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  body.appendParagraph('Показатели: ' + r.labelX + ' и ' + r.labelY + '   N = ' + r.n);
  var usePearson = r.selectedCoeff === 'pearson';
  var coefLabel = usePearson ? 'r-Пирсона' : 'r-Спирмена';
  var val = usePearson ? r.r : r.rho;
  var p   = usePearson ? r.pPearson : r.pSpearman;
  var fP  = function(pv) { return pv < 0.001 ? '< 0,001' : Number(pv).toFixed(4).replace('.', ','); };
  body.appendParagraph(coefLabel + ' = ' + Number(val).toFixed(4).replace('.', ',') +
    ',   уровень статистической значимости: p = ' + fP(p));
  body.appendParagraph(p <= 0.05
    ? 'Связь статистически значима (p ≤ 0,05).'
    : 'Связь статистически незначима (p > 0,05).');

  if (r.studentAnalysis && r.studentAnalysis.trim()) {
    body.appendParagraph('Анализ данных').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentAnalysis.trim());
  }
  if (r.studentConclusion && r.studentConclusion.trim()) {
    body.appendParagraph('Статистический вывод').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentConclusion.trim());
  }
  if (r.studentInterpretation && r.studentInterpretation.trim()) {
    body.appendParagraph('Содержательная интерпретация').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentInterpretation.trim());
  }
}

function addGCToDoc(body, r) {
  var res = r.gcResult;
  body.appendParagraph('СРАВНЕНИЕ ГРУПП').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  body.appendParagraph(res.methodLabel);
  var fP = function(pv) { return pv < 0.001 ? '< 0,001' : Number(pv).toFixed(4).replace('.', ','); };
  var rows = [['Показатель', 'Значение']];
  if (res.method === 'ttest') {
    rows.push(['Группа 1: ' + res.group1, 'N = ' + res.n1 + ', M = ' + res.m1 + ', SD = ' + res.sd1]);
    rows.push(['Группа 2: ' + res.group2, 'N = ' + res.n2 + ', M = ' + res.m2 + ', SD = ' + res.sd2]);
    rows.push(['t', String(res.t)]); rows.push(['df', String(res.df)]); rows.push(['p', fP(res.p)]);
  } else if (res.method === 'mannwhitney') {
    rows.push(['Группа 1: ' + res.group1, 'N = ' + res.n1 + ', Медиана = ' + res.med1]);
    rows.push(['Группа 2: ' + res.group2, 'N = ' + res.n2 + ', Медиана = ' + res.med2]);
    rows.push(['U', String(res.U)]); rows.push(['z', String(res.z)]); rows.push(['p', fP(res.p)]);
  } else if (res.method === 'anova') {
    res.groupStats.forEach(function(g) { rows.push([g.name, 'N = ' + g.n + ', M = ' + g.mean + ', SD = ' + g.sd]); });
    rows.push(['F', String(res.F)]); rows.push(['df', res.dfB + ' / ' + res.dfW]); rows.push(['p', fP(res.p)]);
  } else if (res.method === 'kruskalwallis') {
    res.groupStats.forEach(function(g) { rows.push([g.name, 'N = ' + g.n + ', Медиана = ' + g.median]); });
    rows.push(['H', String(res.H)]); rows.push(['df', String(res.df)]); rows.push(['p', fP(res.p)]);
  } else if (res.method === 'chisquare') {
    rows.push(['χ²', String(res.chi2)]); rows.push(['df', String(res.df)]);
    rows.push(['N', String(res.N)]); rows.push(['p', fP(res.p)]);
  }
  var tbl = body.appendTable(rows);
  tbl.getRow(0).editAsText().setBold(true);
  body.appendParagraph(res.sig
    ? 'Различия статистически значимы (p ≤ 0,05).'
    : 'Различия статистически незначимы (p > 0,05).');

  if (r.studentAnalysis && r.studentAnalysis.trim()) {
    body.appendParagraph('Анализ данных').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentAnalysis.trim());
  }
  if (r.studentConclusion && r.studentConclusion.trim()) {
    body.appendParagraph('Статистический вывод').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentConclusion.trim());
  }
  if (r.studentInterpretation && r.studentInterpretation.trim()) {
    body.appendParagraph('Содержательная интерпретация').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    body.appendParagraph(r.studentInterpretation.trim());
  }
}

function buildTableRows(stats) {
  const rows = [['Показатель', 'Значение']];
  rows.push(['N (объём выборки)', String(stats.n)]);
  if (stats.missing > 0) rows.push(['Пропущено', String(stats.missing)]);
  if (stats.selected.mode && stats.mode) rows.push(['Мода', stats.mode.join(', ')]);
  if (stats.median !== undefined && stats.selected.median) rows.push(['Медиана', String(stats.median)]);
  if (stats.mean !== undefined) {
    if (stats.selected.mean) rows.push(['Среднее (M)', String(stats.mean)]);
    if (stats.selected.sd) {
      rows.push(['Стандартное отклонение (SD)', String(stats.sd)]);
      if (stats.mean && stats.mean !== 0) {
        rows.push(['Коэффициент вариации (CV)', (Math.abs(stats.sd / stats.mean) * 100).toFixed(2) + '%']);
      }
    }
    if (stats.selected.variance) rows.push(['Дисперсия (σ²)', String(stats.variance)]);
  }
  if (stats.min !== undefined && stats.selected.minmax) {
    rows.push(['Минимум', String(stats.min)]);
    rows.push(['Максимум', String(stats.max)]);
  }
  if (stats.mean !== undefined && stats.selected.range) rows.push(['Размах', String(stats.range)]);
  if (stats.mean !== undefined && stats.selected.quartiles) {
    rows.push(['Q1 (25-й перцентиль)', String(stats.q1)]);
    rows.push(['Q3 (75-й перцентиль)', String(stats.q3)]);
    rows.push(['МКР (IQR)', String(stats.iqr)]);
  }
  if (stats.selected.sturges && stats.range !== undefined) {
    const kRaw = 1 + 3.322 * Math.log10(stats.n);
    const k = Math.ceil(kRaw);
    const h = Math.round(stats.range / k * 100) / 100;
    rows.push(['Число интервалов k (Стёрджесс)', 'k = 1 + 3,322 × log₁₀(' + stats.n + ') = ' + kRaw.toFixed(3) + ' ≈ ' + k]);
    rows.push(['Шаг интервала h', 'h = R / k = ' + stats.range + ' / ' + k + ' = ' + h]);
  }
  return rows;
}

function buildNormalityText(stats) {
  let t = '';
  if (stats.normality.sw) {
    const sw = stats.normality.sw;
    t += 'Критерий Шапиро–Уилка: W = ' + sw.W + ', p = ' + sw.p + '\n';
    t += 'Вывод: распределение ' + (sw.normal ? 'не отличается от нормального (p > 0.05).' : 'значимо отличается от нормального (p ≤ 0.05).') + '\n\n';
  }
  if (stats.normality.ks) {
    const ks = stats.normality.ks;
    t += 'Критерий Колмогорова–Смирнова: D = ' + ks.D + ', p = ' + ks.p + '\n';
    t += 'Вывод: распределение ' + (ks.normal ? 'не отличается от нормального (p > 0.05).' : 'значимо отличается от нормального (p ≤ 0.05).');
  }
  return t;
}

// ---- Корреляционный анализ ----

function calculateCorrelation(sheetData, colX, colY) {
  try {
    var xs = [], ys = [];
    sheetData.data.forEach(function(row) {
      var x = parseFloat((row[colX] || '').toString().replace(',', '.'));
      var y = parseFloat((row[colY] || '').toString().replace(',', '.'));
      if (!isNaN(x) && !isNaN(y)) { xs.push(x); ys.push(y); }
    });
    var n = xs.length;
    if (n < 5) return { ok: false, error: 'Недостаточно совместных числовых значений (нужно минимум 5).' };

    var pc = pearsonCorrGS(xs, ys);
    var sc = pearsonCorrGS(ranksGS(xs), ranksGS(ys));

    var sortedX = xs.slice().sort(function(a,b){return a-b;});
    var sortedY = ys.slice().sort(function(a,b){return a-b;});
    var swXRes = shapiroWilk(sortedX);
    var swYRes = shapiroWilk(sortedY);

    var mxVal = xs.reduce(function(s,v){return s+v;},0)/n;
    var myVal = ys.reduce(function(s,v){return s+v;},0)/n;
    var sdXVal = Math.sqrt(xs.reduce(function(s,v){return s+(v-mxVal)*(v-mxVal);},0)/n);
    var sdYVal = Math.sqrt(ys.reduce(function(s,v){return s+(v-myVal)*(v-myVal);},0)/n);
    var ksXRes = kolmogorovSmirnov(sortedX, mxVal, sdXVal);
    var ksYRes = kolmogorovSmirnov(sortedY, myVal, sdYVal);

    var largeSample = n > 50;
    var xNormSW = swXRes ? swXRes.normal : false;
    var yNormSW = swYRes ? swYRes.normal : false;
    var xNormFinal = largeSample ? ksXRes.normal : xNormSW;
    var yNormFinal = largeSample ? ksYRes.normal : yNormSW;

    return {
      ok: true, n: n,
      labelX: sheetData.columns[colX],
      labelY: sheetData.columns[colY],
      r: pc.r, pPearson: pc.p,
      rho: sc.r, pSpearman: sc.p,
      swX: swXRes, swY: swYRes,
      ksX: ksXRes, ksY: ksYRes,
      largeSample: largeSample,
      xNormFinal: xNormFinal, yNormFinal: yNormFinal,
      xs: xs, ys: ys
    };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

function ranksGS(values) {
  var indexed = values.map(function(v,i){return{v:v,i:i};}).sort(function(a,b){return a.v-b.v;});
  var r = new Array(values.length);
  var i = 0;
  while (i < indexed.length) {
    var j = i;
    while (j < indexed.length && indexed[j].v === indexed[i].v) j++;
    var avg = (i + 1 + j) / 2;
    for (var k = i; k < j; k++) r[indexed[k].i] = avg;
    i = j;
  }
  return r;
}

function pearsonCorrGS(xs, ys) {
  var n = xs.length;
  if (n < 3) return { r: null, p: null };
  var mx = xs.reduce(function(s,v){return s+v;},0)/n;
  var my = ys.reduce(function(s,v){return s+v;},0)/n;
  var num = 0, sx = 0, sy = 0;
  for (var i = 0; i < n; i++) {
    var dx = xs[i]-mx, dy = ys[i]-my;
    num += dx*dy; sx += dx*dx; sy += dy*dy;
  }
  var denom = Math.sqrt(sx*sy);
  if (denom === 0) return { r: 0, p: 1 };
  var r = Math.max(-1, Math.min(1, num/denom));
  var tStat = r * Math.sqrt(n-2) / Math.sqrt(Math.max(1e-15, 1 - r*r));
  var p = tDistPValueGS(Math.abs(tStat), n-2);
  return { r: +r.toFixed(4), p: +p.toFixed(4) };
}

function tDistPValueGS(t, df) {
  var x = df / (df + t*t);
  return Math.max(0.0001, Math.min(0.9999, betaIncGS(df/2, 0.5, x)));
}

function betaIncGS(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  var front = Math.exp(lgammaGS(a+b) - lgammaGS(a) - lgammaGS(b) + a*Math.log(x) + b*Math.log(1-x));
  if (x < (a+1)/(a+b+2)) return front * betaIncCFGS(a,b,x) / a;
  return 1 - front * betaIncCFGS(b,a,1-x) / b;
}

function betaIncCFGS(a, b, x) {
  var MAXIT=200, EPS=3e-7, FPMIN=1e-30;
  var qab=a+b, qap=a+1, qam=a-1;
  var c=1, d=1-qab*x/qap;
  if (Math.abs(d)<FPMIN) d=FPMIN;
  d=1/d; var h=d;
  for (var m=1; m<=MAXIT; m++) {
    var m2=2*m;
    var aa=m*(b-m)*x/((qam+m2)*(a+m2));
    d=1+aa*d; if(Math.abs(d)<FPMIN) d=FPMIN;
    c=1+aa/c; if(Math.abs(c)<FPMIN) c=FPMIN;
    d=1/d; h*=d*c;
    aa=-(a+m)*(qab+m)*x/((a+m2)*(qap+m2));
    d=1+aa*d; if(Math.abs(d)<FPMIN) d=FPMIN;
    c=1+aa/c; if(Math.abs(c)<FPMIN) c=FPMIN;
    d=1/d; var del=d*c; h*=del;
    if (Math.abs(del-1)<EPS) break;
  }
  return h;
}

// ---- Сравнение групп ----

function calculateGroupComparison(sheetData, groupCol, valueCol, method) {
  try {
    if (method === 'chisquare') {
      return calcChiSquare(sheetData, groupCol, valueCol);
    }

    var groups = {};
    sheetData.data.forEach(function(row) {
      var g = (row[groupCol] || '').toString().trim();
      var v = parseFloat((row[valueCol] || '').toString().replace(',', '.'));
      if (!g || isNaN(v)) return;
      if (!groups[g]) groups[g] = [];
      groups[g].push(v);
    });

    var groupNames = Object.keys(groups).sort();
    var groupCount = groupNames.length;
    if (groupCount < 2) return { ok: false, error: 'Нужно минимум 2 группы. Проверьте группирующую переменную.' };

    if ((method === 'ttest' || method === 'mannwhitney') && groupCount !== 2) {
      return { ok: false, error: 'Этот метод работает ровно с 2 группами. Найдено: ' + groupCount + '.' };
    }
    if ((method === 'anova' || method === 'kruskalwallis') && groupCount < 3) {
      return { ok: false, error: 'Для этого метода нужно минимум 3 группы. Найдено: ' + groupCount + '.' };
    }

    if (method === 'ttest') return calcTTest(groups, groupNames, sheetData.columns[groupCol], sheetData.columns[valueCol]);
    if (method === 'mannwhitney') return calcMannWhitney(groups, groupNames, sheetData.columns[groupCol], sheetData.columns[valueCol]);
    if (method === 'anova') return calcAnova(groups, groupNames, sheetData.columns[groupCol], sheetData.columns[valueCol]);
    if (method === 'kruskalwallis') return calcKruskalWallis(groups, groupNames, sheetData.columns[groupCol], sheetData.columns[valueCol]);

    return { ok: false, error: 'Неизвестный метод.' };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

function calcTTest(groups, names, groupLabel, valueLabel) {
  var g1 = groups[names[0]], g2 = groups[names[1]];
  var n1 = g1.length, n2 = g2.length;
  if (n1 < 2 || n2 < 2) return { ok: false, error: 'В каждой группе должно быть минимум 2 наблюдения.' };

  var m1 = g1.reduce(function(s,v){return s+v;},0)/n1;
  var m2 = g2.reduce(function(s,v){return s+v;},0)/n2;
  var v1 = g1.reduce(function(s,v){return s+(v-m1)*(v-m1);},0)/(n1-1);
  var v2 = g2.reduce(function(s,v){return s+(v-m2)*(v-m2);},0)/(n2-1);

  var se = Math.sqrt(v1/n1 + v2/n2);
  if (se === 0) return { ok: false, error: 'Стандартная ошибка равна нулю — данные идентичны.' };

  var t = (m1 - m2) / se;
  var dfNum = Math.pow(v1/n1 + v2/n2, 2);
  var dfDen = Math.pow(v1/n1,2)/(n1-1) + Math.pow(v2/n2,2)/(n2-1);
  var df = Math.floor(dfNum / (dfDen || 1));

  var p = Math.min(1, tDistPValueGS(Math.abs(t), df) * 2);

  return {
    ok: true, method: 'ttest', methodLabel: 't-критерий Стьюдента',
    groupLabel: groupLabel, valueLabel: valueLabel,
    group1: names[0], group2: names[1],
    n1: n1, n2: n2,
    m1: +m1.toFixed(3), m2: +m2.toFixed(3),
    sd1: +Math.sqrt(v1).toFixed(3), sd2: +Math.sqrt(v2).toFixed(3),
    t: +t.toFixed(4), df: df, p: +p.toFixed(4), sig: p <= 0.05
  };
}

function calcMannWhitney(groups, names, groupLabel, valueLabel) {
  var g1 = groups[names[0]], g2 = groups[names[1]];
  var n1 = g1.length, n2 = g2.length;
  if (n1 < 1 || n2 < 1) return { ok: false, error: 'Группы пусты.' };

  var all = g1.map(function(v){return{v:v,g:0};}).concat(g2.map(function(v){return{v:v,g:1};}));
  all.sort(function(a,b){return a.v-b.v;});

  var ranks = new Array(all.length);
  var i = 0;
  while (i < all.length) {
    var j = i;
    while (j < all.length && all[j].v === all[i].v) j++;
    var avgRank = (i + 1 + j) / 2;
    for (var k = i; k < j; k++) ranks[k] = avgRank;
    i = j;
  }

  var R1 = 0;
  for (var idx = 0; idx < all.length; idx++) {
    if (all[idx].g === 0) R1 += ranks[idx];
  }

  var U1 = R1 - n1*(n1+1)/2;
  var U2 = n1*n2 - U1;
  var U = Math.min(U1, U2);

  var tieSum = 0;
  i = 0;
  while (i < all.length) {
    var j = i;
    while (j < all.length && all[j].v === all[i].v) j++;
    var t = j - i;
    tieSum += t*t*t - t;
    i = j;
  }
  var N = n1 + n2;
  var sdU = Math.sqrt(n1*n2/12 * (N + 1 - tieSum/(N*(N-1))));
  var z = sdU > 0 ? (U - n1*n2/2) / sdU : 0;
  var p = Math.max(0.0001, Math.min(1, 2 * (1 - normalCDF(Math.abs(z)))));

  var med1 = medianOf(g1), med2 = medianOf(g2);

  return {
    ok: true, method: 'mannwhitney', methodLabel: 'Критерий Манна–Уитни U',
    groupLabel: groupLabel, valueLabel: valueLabel,
    group1: names[0], group2: names[1],
    n1: n1, n2: n2,
    med1: +med1.toFixed(3), med2: +med2.toFixed(3),
    U: +U.toFixed(0), U1: +U1.toFixed(0), U2: +U2.toFixed(0),
    z: +z.toFixed(4), p: +p.toFixed(4), sig: p <= 0.05
  };
}

function calcAnova(groups, names, groupLabel, valueLabel) {
  var k = names.length;
  var N = names.reduce(function(s,n){return s+groups[n].length;},0);
  var grandMean = names.reduce(function(s,n){return s+groups[n].reduce(function(s2,v){return s2+v;},0);},0) / N;

  var SSB = names.reduce(function(s,n){
    var g=groups[n], ni=g.length;
    var mi=g.reduce(function(s2,v){return s2+v;},0)/ni;
    return s + ni*Math.pow(mi-grandMean,2);
  },0);
  var SSW = names.reduce(function(s,n){
    var g=groups[n];
    var mi=g.reduce(function(s2,v){return s2+v;},0)/g.length;
    return s + g.reduce(function(s2,v){return s2+Math.pow(v-mi,2);},0);
  },0);

  var dfB = k-1, dfW = N-k;
  if (dfW <= 0) return { ok: false, error: 'Недостаточно данных для расчёта.' };
  var MSB = SSB/dfB, MSW = SSW/dfW;
  if (MSW === 0) return { ok: false, error: 'Дисперсия внутри групп равна нулю.' };

  var F = MSB/MSW;
  var p = fDistPValue(F, dfB, dfW);

  var groupStats = names.map(function(n){
    var g=groups[n], ni=g.length;
    var mi=g.reduce(function(s,v){return s+v;},0)/ni;
    var sdi=Math.sqrt(g.reduce(function(s,v){return s+Math.pow(v-mi,2);},0)/Math.max(1,ni-1));
    return {name:n, n:ni, mean:+mi.toFixed(3), sd:+sdi.toFixed(3)};
  });

  return {
    ok: true, method: 'anova', methodLabel: 'Однофакторный ANOVA',
    groupLabel: groupLabel, valueLabel: valueLabel,
    k: k, N: N,
    F: +F.toFixed(4), dfB: dfB, dfW: dfW,
    p: +p.toFixed(4), sig: p <= 0.05,
    groupStats: groupStats,
    MSB: +MSB.toFixed(4), MSW: +MSW.toFixed(4)
  };
}

function calcKruskalWallis(groups, names, groupLabel, valueLabel) {
  var k = names.length;
  var allVals = [];
  names.forEach(function(n){
    groups[n].forEach(function(v){allVals.push({v:v,g:n});});
  });
  var N = allVals.length;
  allVals.sort(function(a,b){return a.v-b.v;});

  var ranks = new Array(N);
  var i = 0;
  while (i < N) {
    var j = i;
    while (j < N && allVals[j].v === allVals[i].v) j++;
    var avg = (i+1+j)/2;
    for (var kk = i; kk < j; kk++) ranks[kk] = avg;
    i = j;
  }

  var groupRankSums = {};
  names.forEach(function(n){groupRankSums[n]=0;});
  for (var idx = 0; idx < N; idx++) groupRankSums[allVals[idx].g] += ranks[idx];

  var H = 12/(N*(N+1)) * names.reduce(function(s,n){
    var ni=groups[n].length;
    return s + Math.pow(groupRankSums[n],2)/ni;
  },0) - 3*(N+1);

  var tieSum = 0;
  i = 0;
  while (i < N) {
    var j = i;
    while (j < N && allVals[j].v === allVals[i].v) j++;
    var t = j-i; tieSum += t*t*t-t; i=j;
  }
  var correction = 1 - tieSum/(N*N*N-N);
  if (correction > 0) H = H/correction;

  var df = k-1;
  var p = chiSquarePValue(H, df);

  var groupStats = names.map(function(n){
    var g=groups[n], ni=g.length;
    return {name:n, n:ni, median:+medianOf(g).toFixed(3), rankSum:+groupRankSums[n].toFixed(1)};
  });

  return {
    ok: true, method: 'kruskalwallis', methodLabel: 'Критерий Краскела–Уоллиса',
    groupLabel: groupLabel, valueLabel: valueLabel,
    k: k, N: N, df: df,
    H: +H.toFixed(4), p: +p.toFixed(4), sig: p <= 0.05,
    groupStats: groupStats
  };
}

function calcChiSquare(sheetData, col1, col2) {
  var table = {}, rowSet = {}, colSet = {};
  sheetData.data.forEach(function(row) {
    var r = (row[col1] || '').toString().trim();
    var c = (row[col2] || '').toString().trim();
    if (!r || !c) return;
    if (!table[r]) table[r] = {};
    table[r][c] = (table[r][c] || 0) + 1;
    rowSet[r] = true; colSet[c] = true;
  });

  var rowNames = Object.keys(rowSet).sort();
  var colNames = Object.keys(colSet).sort();
  var R = rowNames.length, C = colNames.length;
  if (R < 2 || C < 2) return { ok: false, error: 'Нужно минимум 2 категории в каждой переменной.' };

  var O = rowNames.map(function(r){
    return colNames.map(function(c){return (table[r]&&table[r][c])||0;});
  });

  var rowSums = rowNames.map(function(_,i){return O[i].reduce(function(s,v){return s+v;},0);});
  var colSums = colNames.map(function(_,j){return rowNames.reduce(function(s,_,i){return s+O[i][j];},0);});
  var N = rowSums.reduce(function(s,v){return s+v;},0);
  if (N === 0) return { ok: false, error: 'Нет данных.' };

  var chi2 = 0, minExpected = Infinity;
  for (var i = 0; i < R; i++) {
    for (var j = 0; j < C; j++) {
      var E = rowSums[i] * colSums[j] / N;
      minExpected = Math.min(minExpected, E);
      if (E > 0) chi2 += Math.pow(O[i][j] - E, 2) / E;
    }
  }

  // Поправка Йетса для таблицы 2×2
  var yatesApplied = false;
  if (R === 2 && C === 2) {
    chi2 = 0;
    for (var i = 0; i < 2; i++) {
      for (var j = 0; j < 2; j++) {
        var E = rowSums[i]*colSums[j]/N;
        if (E > 0) chi2 += Math.pow(Math.max(0, Math.abs(O[i][j]-E)-0.5), 2) / E;
      }
    }
    yatesApplied = true;
  }

  var df = (R-1)*(C-1);
  var p = chiSquarePValue(chi2, df);

  return {
    ok: true, method: 'chisquare', methodLabel: 'Критерий χ² Пирсона',
    col1label: sheetData.columns[col1], col2label: sheetData.columns[col2],
    R: R, C: C, N: N, df: df,
    chi2: +chi2.toFixed(4), p: +p.toFixed(4), sig: p <= 0.05,
    minExpected: +minExpected.toFixed(2),
    yatesApplied: yatesApplied,
    rowNames: rowNames, colNames: colNames, observed: O
  };
}

// ---- Сравнение двух таблиц ----

function calculateTwoTableComparison(sheetData1, col1, label1, sheetData2, col2, label2, method) {
  try {
    var g1 = [], g2 = [];
    sheetData1.data.forEach(function(row) {
      var v = parseFloat((row[col1] || '').toString().replace(',', '.'));
      if (!isNaN(v)) g1.push(v);
    });
    sheetData2.data.forEach(function(row) {
      var v = parseFloat((row[col2] || '').toString().replace(',', '.'));
      if (!isNaN(v)) g2.push(v);
    });
    if (g1.length < 2) return { ok: false, error: 'В первой таблице недостаточно числовых значений в выбранном столбце.' };
    if (g2.length < 2) return { ok: false, error: 'Во второй таблице недостаточно числовых значений в выбранном столбце.' };

    var groups = {};
    groups[label1] = g1;
    groups[label2] = g2;
    var names = [label1, label2];
    var colLabel = sheetData1.columns[col1] + ' / ' + sheetData2.columns[col2];

    if (method === 'ttest')       return calcTTest(groups, names, 'Таблица', colLabel);
    if (method === 'mannwhitney') return calcMannWhitney(groups, names, 'Таблица', colLabel);
    if (method === 'anova')       return calcAnova(groups, names, 'Таблица', colLabel);
    if (method === 'kruskalwallis') return calcKruskalWallis(groups, names, 'Таблица', colLabel);
    return { ok: false, error: 'Неизвестный метод.' };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

function medianOf(arr) {
  var s = arr.slice().sort(function(a,b){return a-b;});
  var n = s.length;
  return n % 2 === 0 ? (s[n/2-1]+s[n/2])/2 : s[Math.floor(n/2)];
}

function buildAnalysis(stats, scaleLabel) {
  let t = 'В ходе анализа исследована переменная «' + stats.colName + '» по ' + scaleLabel.toLowerCase() +
    ' шкале измерения. Объём выборки составил ' + stats.n + ' наблюдений' +
    (stats.missing > 0 ? ' (пропущено: ' + stats.missing + ')' : '') + '.\n\n';
  if (stats.selected.mode !== false) t += 'Мода: ' + stats.mode.join(', ') + '.';
  if (stats.median !== undefined && stats.selected.median !== false) {
    t += ' Медиана: ' + stats.median + '. Диапазон: от ' + stats.min + ' до ' + stats.max + '.';
  }
  if (stats.mean !== undefined && stats.selected.mean !== false) {
    t += '\n\nСреднее: M = ' + stats.mean + ' (SD = ' + stats.sd + '). Размах: ' + stats.range + '. IQR = ' + stats.iqr + ' (Q1 = ' + stats.q1 + ', Q3 = ' + stats.q3 + ').';
  }
  return t;
}
