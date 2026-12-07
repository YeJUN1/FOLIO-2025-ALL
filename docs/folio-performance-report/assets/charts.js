(function () {
  if (!window.echarts) return;

  var style = getComputedStyle(document.documentElement);
  var accent = style.getPropertyValue('--accent').trim();
  var accent2 = style.getPropertyValue('--accent2').trim();
  var ink = style.getPropertyValue('--ink').trim();
  var muted = style.getPropertyValue('--muted').trim();
  var rule = style.getPropertyValue('--rule').trim();
  var bg2 = style.getPropertyValue('--bg2').trim();
  var font = style.getPropertyValue('--font').trim();
  var mono = style.getPropertyValue('--font-mono').trim();

  var baseText = {
    color: ink,
    fontFamily: font,
    fontSize: 12,
  };

  var tooltip = {
    appendToBody: true,
    backgroundColor: bg2,
    borderColor: rule,
    textStyle: baseText,
  };

  var bytesChart = echarts.init(document.getElementById('chart-bytes'), null, { renderer: 'svg' });
  bytesChart.setOption({
    animation: false,
    tooltip: Object.assign({ trigger: 'axis', axisPointer: { type: 'shadow' } }, tooltip),
    legend: {
      top: 4,
      right: 6,
      itemWidth: 12,
      itemHeight: 12,
      textStyle: { color: muted, fontSize: 12, fontFamily: font },
      data: ['首屏阻塞', '后台渐进'],
    },
    grid: { left: 48, right: 22, top: 52, bottom: 34 },
    xAxis: {
      type: 'category',
      data: ['优化前', '优化后'],
      axisLine: { lineStyle: { color: rule } },
      axisTick: { show: false },
      axisLabel: { color: ink, fontSize: 13, fontFamily: font },
    },
    yAxis: {
      type: 'value',
      name: 'MB',
      max: 4.6,
      interval: 1,
      nameTextStyle: { color: muted, fontFamily: mono, fontSize: 11, padding: [0, 0, 6, 0] },
      axisLabel: { color: muted, fontFamily: mono, fontSize: 11 },
      splitLine: { lineStyle: { color: rule, type: 'dashed' } },
      axisLine: { show: false },
    },
    series: [
      {
        name: '首屏阻塞',
        type: 'bar',
        stack: 'total',
        barWidth: 74,
        itemStyle: { color: accent, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: 'inside',
          color: bg2,
          fontFamily: mono,
          fontSize: 11,
          formatter: function (params) {
            return params.value > 0 ? params.value.toFixed(2) + ' MB' : '';
          },
        },
        data: [3.88, 2.16],
      },
      {
        name: '后台渐进',
        type: 'bar',
        stack: 'total',
        barWidth: 74,
        itemStyle: { color: accent2, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: 'inside',
          color: bg2,
          fontFamily: mono,
          fontSize: 11,
          formatter: function (params) {
            return params.value > 0 ? params.value.toFixed(2) + ' MB' : '';
          },
        },
        data: [0, 1.72],
      },
    ],
  });

  var bandwidthChart = echarts.init(document.getElementById('chart-bandwidth'), null, { renderer: 'svg' });
  bandwidthChart.setOption({
    animation: false,
    tooltip: Object.assign({ trigger: 'axis', axisPointer: { type: 'shadow' } }, tooltip),
    legend: {
      top: 4,
      right: 6,
      itemWidth: 12,
      itemHeight: 12,
      textStyle: { color: muted, fontSize: 12, fontFamily: font },
      data: ['优化前', '优化后'],
    },
    grid: { left: 48, right: 22, top: 52, bottom: 34 },
    xAxis: {
      type: 'category',
      data: ['5 Mbps', '20 Mbps', '50 Mbps', '100 Mbps'],
      axisLine: { lineStyle: { color: rule } },
      axisTick: { show: false },
      axisLabel: { color: ink, fontSize: 12, fontFamily: mono },
    },
    yAxis: {
      type: 'value',
      name: '秒',
      max: 8,
      interval: 1,
      nameTextStyle: { color: muted, fontFamily: mono, fontSize: 11, padding: [0, 0, 6, 0] },
      axisLabel: { color: muted, fontFamily: mono, fontSize: 11 },
      splitLine: { lineStyle: { color: rule, type: 'dashed' } },
      axisLine: { show: false },
    },
    series: [
      {
        name: '优化前',
        type: 'bar',
        barWidth: 26,
        itemStyle: { color: accent2, borderRadius: [3, 3, 0, 0] },
        label: {
          show: true,
          position: 'top',
          color: muted,
          fontFamily: mono,
          fontSize: 10,
          formatter: function (params) {
            return params.value.toFixed(1) + 's';
          },
        },
        data: [6.2, 1.6, 0.6, 0.31],
      },
      {
        name: '优化后',
        type: 'bar',
        barWidth: 26,
        itemStyle: { color: accent, borderRadius: [3, 3, 0, 0] },
        label: {
          show: true,
          position: 'top',
          color: accent,
          fontFamily: mono,
          fontSize: 10,
          formatter: function (params) {
            return params.value.toFixed(1) + 's';
          },
        },
        data: [3.5, 0.9, 0.35, 0.17],
      },
    ],
  });

  window.addEventListener('resize', function () {
    bytesChart.resize();
    bandwidthChart.resize();
  });
})();
