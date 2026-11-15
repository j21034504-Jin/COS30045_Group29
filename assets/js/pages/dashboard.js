// Dashboard page: every main chart on one screen. Each chart has its own filters right under its title,
// and a few charts are linked (click a road user to see what they hit, drag the trend to set the key numbers).
// Written with help from Claude (Anthropic) AI and reviewed by Group 29. Patterns follow the D3 v7 docs (d3js.org).
(async function () {
  const { colours, fmt, loadCSV, tooltip } = G29;
  // Same as G29.makeSvg, but with role="group" (not "img") so screen readers can reach
  // the focusable bars, points and cells inside each chart.
  const makeSvg = (selector, options) => {
    const made = G29.makeSvg(selector, options);
    made.svg.attr("role", "group");
    return made;
  };

  const [yearly, userCp, userAge, ageSex, states, remote, months, fn] = await Promise.all([
    loadCSV("yearly_total", "#chart-trend"),
    loadCSV("how_user_counterparty", "#chart-users"),
    loadCSV("how_user_age", "#chart-age"),
    loadCSV("who_age_sex", "#chart-age"),
    loadCSV("where_state", "#chart-states"),
    loadCSV("where_remoteness", "#chart-remote"),
    loadCSV("trend_month", "#chart-months"),
    loadCSV("who_first_nations", "#chart-fn"),
  ]);
  const geo = await d3.json("data/aus_states.geojson").catch(() => null);

  /* ---------------- Labels and helpers ---------------- */
  const YEARS = d3.range(2011, 2022);
  const SHORT = {
    "Car driver, passenger or unknown position": "Car occupant",
    "Heavy transport driver, passenger or unknown position": "Truck occupant",
    "Pick-up truck or van occupant": "Pick-up or van",
    "Car, pick-up truck or van": "Car, pick-up or van",
    "Fixed or stationary object": "Fixed object",
    "Non-collision transport accident": "No collision",
    "First Nations people": "First Nations",
  };
  const short = (s) => SHORT[s] ?? s;
  const dash = (s) => String(s).replace("-", "–");
  const AGE_ORDER = ["0-7", "8-16", "17-25", "26-39", "40-64", "65-74", "75+"];
  const STATE_NAMES = { ACT: "Australian Capital Territory", NSW: "New South Wales", NT: "Northern Territory", Qld: "Queensland", SA: "South Australia", Tas: "Tasmania", Vic: "Victoria", WA: "Western Australia" };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const days = d3.format(".1f");
  const compact = d3.format(".3~s");
  const signed = (v) => (v > 0 ? "+" : "") + fmt.percent(v);
  const widthOf = (sel) => document.querySelector(sel).getBoundingClientRect().width || 600;
  const word = (m) => (m === "bed_days" ? "bed days" : "hospitalisations");
  const yearText = (y) => (y == null ? "2011–2021" : y);
  const inYear = (y) => (d) => y == null || d.Year === y;
  const USERS = d3.rollups(userCp, (v) => d3.sum(v, (d) => d.Hospitalisations), (d) => d.road_user_group)
    .sort((a, b) => b[1] - a[1]).map((d) => d[0]);

  /* ---------------- Each card keeps its own filter settings ---------------- */
  const f = {
    kpi: { from: 2011, to: 2021 },
    trend: { measure: "Hospitalisations", user: null, sex: null },
    users: { year: null, measure: "Hospitalisations" },
    age: { year: null, measure: "Hospitalisations", sex: null, user: null },
    hit: { year: null, user: null },
    states: { from: 2011, to: 2021, measure: "Hospitalisations", show: "change" },
    remote: { mode: "index", measure: "Hospitalisations" },
    months: { year: null },
    fn: { from: 2011, to: 2021, measure: "Hospitalisations" },
  };
  const draw = {}; // card name -> draw function, filled in below

  /* ---------------- Small filter controls (built under each card title) ---------------- */
  let uid = 0;
  function selectCtl(card, key, label, options, fmtOpt) {
    const id = `c${uid++}`;
    const wrap = d3.select(`#${card}-controls`).append("span").attr("class", "ctl");
    wrap.append("label").attr("for", id).text(label);
    const sel = wrap.append("select").attr("id", id)
      .on("change", (e) => { const v = e.target.value; f[card][key] = v === "all" ? null : isNaN(+v) ? v : +v; draw[card](); });
    sel.selectAll("option").data(options).join("option")
      .attr("value", (d) => d ?? "all").text(fmtOpt);
    return () => sel.property("value", f[card][key] ?? "all"); // sync function
  }
  const yearCtl = (card, key = "year", label = "Year") => selectCtl(card, key, label, key === "year" ? [null, ...YEARS] : YEARS, (d) => d ?? "All years");
  const userCtl = (card) => selectCtl(card, "user", "Road user", [null, ...USERS], (d) => (d ? short(d) : "All"));
  function segCtl(card, key, label, options) {
    const seg = d3.select(`#${card}-controls`).append("span").attr("class", "seg").attr("role", "group").attr("aria-label", label);
    const btns = seg.selectAll("button").data(options).join("button").attr("type", "button").text((d) => d.label)
      .on("click", (e, d) => { f[card][key] = d.value; sync(); draw[card](); });
    const sync = () => btns.attr("aria-pressed", (d) => d.value === f[card][key]);
    sync();
    return sync;
  }
  const measureCtl = (card) => segCtl(card, "measure", "Measure", [{ label: "Cases", value: "Hospitalisations" }, { label: "Bed days", value: "bed_days" }]);
  const sexCtl = (card) => segCtl(card, "sex", "Sex", [{ label: "All", value: null }, { label: "Male", value: "Male" }, { label: "Female", value: "Female" }]);

  // Ranges: if From is after To, swap them so the chart still makes sense.
  function fixRange(card) {
    const r = f[card];
    if (r.from > r.to) [r.from, r.to] = [r.to, r.from];
  }

  /* ---------------- Clickable shapes ---------------- */
  // Tooltip on hover and keyboard focus. Enter or Space acts like a click.
  function interactive(sel, html, onPick) {
    sel.attr("tabindex", 0).attr("role", "img").attr("aria-label", (d) => html(d).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
      .on("mousemove", (e, d) => tooltip.show(e, html(d)))
      .on("mouseleave blur", () => tooltip.hide())
      .on("focus", function (e, d) {
        const r = this.getBoundingClientRect();
        tooltip.show({ clientX: r.right, clientY: r.top }, html(d));
      });
    if (onPick) {
      sel.attr("role", "button").style("cursor", "pointer")
        .on("click", (e, d) => onPick(d))
        .on("keydown", (e, d) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(d); } });
    }
  }

  // Horizontal bar chart. rows: [{ key, label, value }]
  function hbars(sel, rows, { selected = null, onPick = null, tip, left = 120, valueFmt = compact, rowH = 26 } = {}) {
    const { svg, g, width } = makeSvg(sel, { height: rows.length * rowH + 8, margin: { top: 4, right: 50, bottom: 4, left } });
    const x = d3.scaleLinear([0, d3.max(rows, (d) => d.value) || 1], [0, width]);
    const y = d3.scaleBand(rows.map((d) => d.key), [0, rows.length * rowH]).padding(0.25);
    svg.attr("aria-label", `Bar chart: ${rows.map((d) => `${d.label} ${fmt.number(Math.round(d.value))}`).join(", ")}`);
    g.selectAll("text.lab").data(rows).join("text").attr("class", "lab")
      .attr("x", -8).attr("y", (d) => y(d.key) + y.bandwidth() / 2).attr("dy", "0.35em").attr("text-anchor", "end")
      .text((d) => d.label);
    const bars = g.selectAll("rect").data(rows).join("rect")
      .attr("x", 0).attr("y", (d) => y(d.key)).attr("height", y.bandwidth()).attr("rx", 4)
      .attr("width", (d) => Math.max(1, x(d.value)))
      .attr("fill", (d) => (selected == null ? colours.main : d.key === selected ? colours.highlight : colours.muted))
      .attr("aria-pressed", onPick ? (d) => d.key === selected : null);
    g.selectAll("text.val").data(rows).join("text").attr("class", "val")
      .attr("x", (d) => x(d.value) + 6).attr("y", (d) => y(d.key) + y.bandwidth() / 2).attr("dy", "0.35em")
      .text((d) => valueFmt(d.value));
    interactive(bars, tip, onPick);
  }

  /* ================= Key numbers ================= */
  const syncKpiFrom = yearCtl("kpi", "from", "From");
  const syncKpiTo = yearCtl("kpi", "to", "To");
  draw.kpi = function () {
    fixRange("kpi");
    syncKpiFrom(); syncKpiTo();
    const { from, to } = f.kpi;
    const sel = yearly.filter((d) => d.Year >= from && d.Year <= to);
    const hosp = d3.sum(sel, (d) => d.Hospitalisations);
    const beds = d3.sum(sel, (d) => d.bed_days);
    const a = yearly.find((d) => d.Year === from);
    const b = yearly.find((d) => d.Year === to);
    const span = from === to ? `${from}` : `${from}–${to}`;
    const kpis = [
      { v: fmt.number(hosp), l: `hospitalisations, ${span}` },
      { v: fmt.number(beds), l: `bed days, ${span}` },
      { v: days(beds / hosp), l: "days average stay" },
      { v: from === to ? "–" : signed(b.Hospitalisations / a.Hospitalisations - 1), l: from === to ? "pick two years to see change" : `change, ${from} to ${to}` },
    ];
    d3.select("#kpis").selectAll(".kpi").data(kpis).join((enter) => {
      const k = enter.append("div").attr("class", "kpi");
      k.append("div").attr("class", "value");
      k.append("div").attr("class", "label");
      return k;
    })
      .call((k) => k.select(".value").text((d) => d.v))
      .call((k) => k.select(".label").text((d) => d.l));
    // Show the chosen years on the trend chart too
    if (draw.trend) draw.trend();
  };

  /* ================= Trend ================= */
  measureCtl("trend");
  userCtl("trend");
  sexCtl("trend");
  // No BITRE table has road user and sex together, so road user wins when both are set.
  function trendRows() {
    const { user, sex } = f.trend;
    const sum = (rows) => d3.rollups(rows, (v) => ({ Hospitalisations: d3.sum(v, (d) => d.Hospitalisations), bed_days: d3.sum(v, (d) => d.bed_days) }), (d) => d.Year)
      .map(([Year, s]) => ({ Year, ...s })).sort((a, b) => a.Year - b.Year);
    if (user) return sum(userCp.filter((d) => d.road_user_group === user));
    if (sex) return sum(ageSex.filter((d) => d.Sex === sex));
    return yearly;
  }
  draw.trend = function () {
    const sel = "#chart-trend";
    const { measure, user, sex } = f.trend;
    const { from, to } = f.kpi;
    const val = (d) => d[measure];
    const rows = trendRows();
    const { svg, g, width, height } = makeSvg(sel, { height: 250, margin: { top: 16, right: 16, bottom: 28, left: 48 } });
    const x = d3.scaleLinear([2011, 2021], [0, width]);
    const y = d3.scaleLinear([0, d3.max(rows, val)], [height, 0]).nice();
    svg.attr("aria-label", `Line chart of ${word(measure)} each year, 2011 to 2021.`);
    if (!(from === 2011 && to === 2021)) {
      g.append("rect").attr("class", "range-band")
        .attr("x", x(from) - 8).attr("width", x(to) - x(from) + 16).attr("y", 0).attr("height", height).attr("rx", 8);
    }
    g.append("g").attr("class", "grid").call(d3.axisLeft(y).ticks(4).tickSize(-width).tickFormat(""));
    g.append("g").attr("transform", `translate(0,${height})`)
      .call(d3.axisBottom(x).ticks(widthOf(sel) < 500 ? 5 : 11).tickFormat(d3.format("d")));
    g.append("g").call(d3.axisLeft(y).ticks(4).tickFormat(compact));
    // Drag across the chart to set the years for the key numbers (snaps to whole years)
    const brush = d3.brushX().extent([[0, 0], [width, height]])
      .on("end", (event) => {
        if (!event.sourceEvent || !event.selection) return;
        const [a, b] = event.selection.map((px) => Math.round(x.invert(px)));
        Object.assign(f.kpi, { from: Math.max(2011, a), to: Math.min(2021, b) });
        draw.kpi();
      });
    g.append("g").attr("class", "brush").call(brush);
    g.append("path").datum(rows).attr("fill", "none").attr("stroke", colours.main).attr("stroke-width", 3).attr("pointer-events", "none")
      .attr("d", d3.line().x((d) => x(d.Year)).y((d) => y(val(d))));
    const dots = g.selectAll("circle").data(rows).join("circle")
      .attr("cx", (d) => x(d.Year)).attr("cy", (d) => y(val(d))).attr("r", 5)
      .attr("fill", (d) => (d.Year >= from && d.Year <= to ? colours.main : colours.muted))
      .attr("stroke", "var(--c-surface)").attr("stroke-width", 2);
    interactive(dots, (d) => `<strong>${d.Year}</strong><br>${fmt.number(val(d))} ${word(measure)}<br><em>Click to set the key numbers to ${d.Year}</em>`,
      (d) => { Object.assign(f.kpi, f.kpi.from === d.Year && f.kpi.to === d.Year ? { from: 2011, to: 2021 } : { from: d.Year, to: d.Year }); draw.kpi(); });
    const who = user ? short(user) : sex ?? "Everyone";
    d3.select("#card-trend-title").text(`${measure === "bed_days" ? "Bed days" : "Hospitalisations"} each year: ${who.toLowerCase() === "everyone" ? "everyone" : who.toLowerCase()}`);
    d3.select("#card-trend-off").text(user && sex ? "Showing the road user only: BITRE has no data by road user and sex together." : "");
  };

  /* ================= Road users ================= */
  yearCtl("users");
  measureCtl("users");
  draw.users = function () {
    const { year, measure } = f.users;
    const rows = d3.rollups(userCp.filter(inYear(year)), (v) => d3.sum(v, (d) => d[measure]), (d) => d.road_user_group)
      .map(([key, value]) => ({ key, label: short(key), value })).sort((a, b) => b.value - a.value);
    const total = d3.sum(rows, (d) => d.value);
    hbars("#chart-users", rows, {
      selected: f.hit.user, left: 112,
      tip: (d) => `<strong>${short(d.key)}, ${yearText(year)}</strong><br>${fmt.number(d.value)} ${word(measure)} (${fmt.percent(d.value / total)})<br><em>Click to see what they hit</em>`,
      onPick: (d) => { f.hit.user = f.hit.user === d.key ? null : d.key; syncHitUser(); draw.hit(); draw.users(); },
    });
  };

  /* ================= Age and sex ================= */
  yearCtl("age");
  measureCtl("age");
  sexCtl("age");
  userCtl("age");
  // Same pyramid as the Who page: men on the left, women on the right, youngest at the bottom.
  draw.age = function () {
    const sel = "#chart-age";
    const { year, measure, sex, user } = f.age;
    const val = (d) => d[measure];
    const sexColour = (s) => (s === "Male" ? colours.main : colours.categories[1]);
    const ages = AGE_ORDER.slice().reverse();
    if (user) {
      // BITRE has no road user by sex split, so one road user is shown as plain bars by age.
      const r = userAge.filter((d) => inYear(year)(d) && d.road_user_group === user);
      const rows = ages.map((a) => ({ key: a, label: dash(a), value: d3.sum(r.filter((d) => d.age_group === a), val) }));
      hbars(sel, rows, { left: 44, rowH: 30, tip: (d) => `<strong>${short(user)}, ${d.label}, ${yearText(year)}</strong><br>${fmt.number(d.value)} ${word(measure)}` });
      d3.select("#card-age-off").text(sex ? "Sex is ignored for one road user: BITRE has no data by road user and sex together." : "One road user has no split by sex, so this shows all ages together.");
      return;
    }
    d3.select("#card-age-off").text("");
    const r = ageSex.filter(inYear(year));
    const data = ["Male", "Female"].flatMap((s) => AGE_ORDER.map((a) => ({ Sex: s, age: a, v: d3.sum(r.filter((d) => d.age_group === a && d.Sex === s), val) })));
    const { svg, g, width, height } = makeSvg(sel, { height: 270, margin: { top: 26, right: 30, bottom: 24, left: 30 } });
    svg.attr("aria-label", `Population pyramid of ${word(measure)} by age and sex, ${yearText(year)}`);
    const gap = 44;
    const half = (width - gap) / 2;
    const max = d3.max(data, (d) => d.v) || 1;
    const xM = d3.scaleLinear([0, max], [half, 0]).nice();
    const xF = d3.scaleLinear([0, max], [half + gap, width]).nice();
    const y = d3.scaleBand(ages, [0, height]).padding(0.18);
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(xM).ticks(2).tickFormat(compact));
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(xF).ticks(2).tickFormat(compact));
    const total = d3.sum(data, (d) => d.v);
    const share = (s) => fmt.percent(d3.sum(data.filter((d) => d.Sex === s), (d) => d.v) / total);
    g.append("text").attr("class", "end-label").attr("x", half).attr("y", -12).attr("text-anchor", "end").attr("fill", sexColour("Male")).text(`Men · ${share("Male")}`);
    g.append("text").attr("class", "end-label").attr("x", half + gap).attr("y", -12).attr("fill", sexColour("Female")).text(`Women · ${share("Female")}`);
    g.append("g").selectAll("text").data(ages).join("text").attr("class", "lab")
      .attr("x", half + gap / 2).attr("y", (a) => y(a) + y.bandwidth() / 2).attr("dy", "0.35em").attr("text-anchor", "middle").text(dash);
    const male = (d) => d.Sex === "Male";
    const bars = g.selectAll("rect.bar").data(data).join("rect").attr("class", "bar")
      .attr("y", (d) => y(d.age)).attr("height", y.bandwidth()).attr("rx", 3)
      .attr("x", (d) => (male(d) ? xM(d.v) : half + gap))
      .attr("width", (d) => Math.max(1, male(d) ? half - xM(d.v) : xF(d.v) - (half + gap)))
      // The sex filter keeps the other side as grey context instead of hiding it
      .attr("fill", (d) => (!sex || d.Sex === sex ? sexColour(d.Sex) : colours.muted))
      .attr("opacity", (d) => (!sex || d.Sex === sex ? 1 : 0.35));
    interactive(bars, (d) => `<strong>${d.Sex === "Male" ? "Men" : "Women"} aged ${dash(d.age)}, ${yearText(year)}</strong><br>${fmt.number(d.v)} ${word(measure)}`);
  };

  /* ================= What they hit ================= */
  yearCtl("hit");
  const syncHitUser = userCtl("hit");
  // Same 100% stacked bars as the How page: one bar per road user, split by what they hit.
  const CP_GROUPS = ["Car, pick-up truck or van", "Fixed or stationary object", "Non-collision transport accident", "Other"];
  const cpColour = (cp) => ({ "Car, pick-up truck or van": colours.main, "Fixed or stationary object": colours.categories[1], "Non-collision transport accident": colours.highlight }[cp] ?? colours.muted);
  draw.hit = function () {
    const sel = "#chart-hit";
    const { year, user } = f.hit;
    const r = userCp.filter(inYear(year));
    const rows = USERS.map((group) => {
      const v = r.filter((d) => d.road_user_group === group);
      const total = d3.sum(v, (d) => d.Hospitalisations);
      let start = 0;
      const segments = CP_GROUPS.map((cp) => {
        const count = d3.sum(v.filter((d) => d.counterparty_group === cp), (d) => d.Hospitalisations);
        const seg = { group, cp, count, share: total ? count / total : 0, start };
        start += seg.share;
        return seg;
      });
      return { group, total, segments };
    });
    const rowH = 30;
    // Right margin leaves room for half of the centred "100%" axis label, so it is not clipped
    const { svg, g, width, height } = makeSvg(sel, { height: rows.length * rowH + 30, margin: { top: 4, right: 18, bottom: 22, left: 108 } });
    svg.attr("aria-label", `Stacked bar chart of what each road user hit, ${yearText(year)}`);
    const x = d3.scaleLinear([0, 1], [0, width]);
    const y = d3.scaleBand(rows.map((d) => d.group), [0, height]).padding(0.28);
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x).ticks(4).tickFormat(fmt.percent));
    g.selectAll("text.lab").data(rows).join("text").attr("class", "lab")
      .attr("x", -6).attr("y", (d) => y(d.group) + y.bandwidth() / 2).attr("dy", "0.35em").attr("text-anchor", "end")
      .attr("font-weight", (d) => (d.group === user ? 700 : null)).text((d) => short(d.group));
    const faded = (d) => user && d.group !== user;
    const segs = rows.flatMap((d) => d.segments);
    const bars = g.selectAll("rect.seg").data(segs).join("rect").attr("class", "seg")
      .attr("x", (d) => x(d.start)).attr("y", (d) => y(d.group)).attr("height", y.bandwidth())
      .attr("width", (d) => Math.max(0, x(d.share) - 1)).attr("fill", (d) => cpColour(d.cp)).attr("opacity", (d) => (faded(d) ? 0.3 : 1));
    interactive(bars, (d) => `<strong>${short(d.group)}, ${yearText(year)}</strong><br>Hit: ${d.cp === "Other" ? "other or unspecified" : short(d.cp).toLowerCase()}` +
      `<br>${fmt.number(d.count)} hospitalisations<br>${fmt.percent(d.share)} of ${short(d.group).toLowerCase()} cases`);
    const isDark = (c) => d3.hsl(c).l < 0.5;
    g.selectAll("text.seg-label").data(segs.filter((d) => x(d.share) > 30 && !faded(d))).join("text").attr("class", "seg-label")
      .attr("x", (d) => x(d.start) + 4).attr("y", (d) => y(d.group) + y.bandwidth() / 2).attr("dy", "0.35em")
      .style("font-size", "10px").style("fill", (d) => (isDark(cpColour(d.cp)) ? "#fff" : "#000")).style("pointer-events", "none")
      .text((d) => fmt.percent(d.share));
    // Colour key
    const key = d3.select("#card-hit-key").html("");
    key.selectAll("span").data(CP_GROUPS).join("span").attr("class", "key-item")
      .html((cp) => `<i style="background:${cpColour(cp)}"></i>${short(cp)}`);
    // Most road user names take a plain "s"; these two would read wrongly ("other or unknowns")
    const PLURAL = { "Other or unknown": "other or unknown road users", "Pick-up truck or van occupant": "pick-up or van occupants" };
    d3.select("#card-hit-title").text(user ? `What ${PLURAL[user] ?? `${short(user).toLowerCase()}s`} hit` : "What people hit");
  };

  /* ================= States ================= */
  // Same map as the Where page: % change on a purple to orange scale (rises orange), totals on cividis.
  yearCtl("states", "from", "From");
  yearCtl("states", "to", "To");
  segCtl("states", "show", "Map shows", [{ label: "Change", value: "change" }, { label: "Total", value: "total" }]);
  measureCtl("states");
  const BREAKS = { NSW: "2017: NSW changed how it counts admissions", Vic: "2012: Vic changed how it counts admissions" };
  draw.states = function () {
    fixRange("states");
    d3.selectAll("#states-controls select").each(function (d, i) { this.value = i === 0 ? f.states.from : f.states.to; });
    const { from, to, measure } = f.states;
    const sel = "#chart-states";
    const wrap = d3.select(sel);
    wrap.selectAll("*").remove();
    if (!geo) { wrap.text("Sorry, the map could not be loaded."); return; }
    // Change needs two different years; with one year the map shows the total for that year.
    const show = f.states.show === "change" && from !== to ? "change" : "total";
    const sum = (y0, y1) => d3.rollup(states.filter((d) => d.Year >= y0 && d.Year <= y1), (v) => d3.sum(v, (d) => d[measure]), (d) => d.state);
    const total = sum(from, to);
    const a = sum(from, from);
    const b = sum(to, to);
    const info = new Map([...total].map(([k, v]) => [k, { total: v, change: b.get(k) / a.get(k) - 1 }]));
    const valueOf = (k) => (show === "change" ? info.get(k).change : info.get(k).total);
    const maxAbs = d3.max([...info.values()], (d) => Math.abs(d.change)) || 0.01;
    const maxTotal = d3.max([...info.values()], (d) => d.total);
    const scale = show === "change"
      ? d3.scaleDiverging([-maxAbs, 0, maxAbs], d3.interpolatePuOr)
      : d3.scaleSequential([0, maxTotal], colours.sequential);
    const range = from === to ? from : `${from}–${to}`;
    // The question under the title names the colours of whichever scale is showing
    d3.select("#card-states-question").text(show === "change"
      ? "Which states rose or fell? Orange went up, purple went down. Hover for exact numbers."
      : "Which states have the most? Yellow is more, dark blue is fewer. Hover for exact numbers.");

    const width = widthOf(sel);
    const height = Math.round(width * 0.78);
    const svg = wrap.append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", "100%").attr("role", "group")
      .attr("aria-label", show === "change"
        ? `Map of ${word(measure)} change from ${from} to ${to} by state`
        : `Map of ${word(measure)} by state, ${range}`);
    const path = d3.geoPath(d3.geoMercator().fitExtent([[6, 6], [width - 40, height - 52]], geo));
    const tip = (k) => `<strong>${STATE_NAMES[k]}, ${range}</strong><br>${fmt.number(info.get(k).total)} ${word(measure)}` +
      (from !== to ? `<br>${signed(info.get(k).change)} from ${from} to ${to}` : "") +
      (BREAKS[k] ? `<br><em>${BREAKS[k]}</em>` : "");
    const shapes = svg.append("g").selectAll("path").data(geo.features).join("path")
      .attr("class", "state").attr("d", path).attr("fill", (ft) => scale(valueOf(ft.properties.state)));
    interactive(shapes.datum((ft) => ft.properties.state), tip);

    // Labels: ACT is tiny, so its label sits off the coast with a short leader line.
    const isDark = (c) => d3.hsl(c).l < 0.5;
    const act = geo.features.find((ft) => ft.properties.state === "ACT");
    const [ax, ay] = path.centroid(act);
    svg.append("line").attr("class", "note-line").attr("x1", ax).attr("y1", ay).attr("x2", ax + 20).attr("y2", ay + 3);
    svg.append("g").selectAll("text").data(geo.features).join("text")
      .attr("class", (ft) => (ft.properties.state === "ACT" ? "map-label act" : `map-label${isDark(scale(valueOf(ft.properties.state))) ? " light" : ""}`))
      .attr("text-anchor", (ft) => (ft.properties.state === "ACT" ? "start" : "middle"))
      .attr("x", (ft) => (ft.properties.state === "ACT" ? ax + 22 : path.centroid(ft)[0]))
      .attr("y", (ft) => (ft.properties.state === "ACT" ? ay + 6 : path.centroid(ft)[1] + (ft.properties.state === "Vic" ? 4 : 0)))
      .attr("dy", "0.35em").text((ft) => ft.properties.state);

    // Legend
    const lw = Math.min(220, width - 20);
    const lg = svg.append("g").attr("transform", `translate(${(width - lw) / 2},${height - 34})`);
    const [lo, hi] = show === "change" ? [-maxAbs, maxAbs] : [0, maxTotal];
    const grad = lg.append("defs").append("linearGradient").attr("id", "states-grad");
    d3.range(0, 1.01, 0.1).forEach((t) => grad.append("stop").attr("offset", `${t * 100}%`).attr("stop-color", scale(lo + t * (hi - lo))));
    lg.append("text").attr("class", "legend-title").attr("y", -6).text(show === "change" ? `Change, ${from} to ${to}` : `${word(measure)[0].toUpperCase()}${word(measure).slice(1)}, ${range}`);
    lg.append("rect").attr("width", lw).attr("height", 9).attr("rx", 3).attr("fill", "url(#states-grad)");
    lg.append("g").attr("transform", "translate(0,9)")
      .call(d3.axisBottom(d3.scaleLinear([lo, hi], [0, lw])).ticks(4).tickSize(3).tickFormat(show === "change" ? signed : compact))
      .call((g) => g.select(".domain").remove());
    d3.select("#card-states-off").text(f.states.show === "change" && from === to ? "Change needs two different years, so the map shows the total for that year." : "");
  };

  /* ================= Remoteness ================= */
  // Same lines as the Where page: growth index (2011 = 100) by default, counts by toggle.
  segCtl("remote", "mode", "Scale", [{ label: "Growth (2011 = 100)", value: "index" }, { label: "Count", value: "count" }]);
  measureCtl("remote");
  const AREAS = ["Major Cities", "Regional", "Remote"];
  const areaColour = (a) => (a === "Major Cities" ? colours.main : a === "Remote" ? colours.highlight : colours.muted);
  draw.remote = function () {
    const sel = "#chart-remote";
    const { mode, measure } = f.remote;
    const byArea = d3.group(remote.filter((d) => AREAS.includes(d.remoteness)), (d) => d.remoteness);
    const base = new Map(AREAS.map((k) => [k, byArea.get(k).find((d) => d.Year === 2011)[measure]]));
    const val = (d) => (mode === "index" ? (d[measure] / base.get(d.remoteness)) * 100 : d[measure]);
    const { svg, g, width, height } = makeSvg(sel, { height: 230, margin: { top: 22, right: 92, bottom: 24, left: 40 } });
    svg.attr("aria-label", `Line chart of ${word(measure)} in Major Cities, Regional and Remote areas, 2011 to 2021${mode === "index" ? ", as growth since 2011" : ""}`);
    const x = d3.scaleLinear([2011, 2021], [0, width]);
    const maxV = d3.max(remote.filter((d) => AREAS.includes(d.remoteness)), val);
    const y = d3.scaleLinear([0, mode === "index" ? Math.max(130, maxV) : maxV], [height, 0]).nice();
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x).tickValues([2011, 2016, 2021]).tickFormat(d3.format("d")));
    g.append("g").call(d3.axisLeft(y).ticks(4).tickFormat(mode === "index" ? d3.format("d") : compact));
    g.append("text").attr("class", "legend-title").attr("x", -32).attr("y", -10).text(mode === "index" ? "2011 = 100" : `${word(measure)} a year`);
    if (mode === "index") g.append("line").attr("class", "note-line").attr("x1", 0).attr("x2", width).attr("y1", y(100)).attr("y2", y(100));
    const line = d3.line().x((d) => x(d.Year)).y((d) => y(val(d)));
    for (const a of AREAS) {
      const rows = byArea.get(a).sort((p, q) => p.Year - q.Year);
      g.append("path").datum(rows).attr("fill", "none").attr("stroke", areaColour(a)).attr("stroke-width", a === "Regional" ? 2 : 2.5).attr("d", line);
      const dots = g.selectAll(null).data(rows).join("circle")
        .attr("cx", (d) => x(d.Year)).attr("cy", (d) => y(val(d))).attr("r", 3).attr("fill", areaColour(a));
      interactive(dots, (d) => `<strong>${a}, ${d.Year}</strong><br>${fmt.number(d[measure])} ${word(measure)}` +
        (mode === "index" ? `<br>Index ${Math.round(val(d))} (2011 = 100)` : ""));
      const last = rows[rows.length - 1];
      const ch = last[measure] / base.get(a) - 1;
      g.append("text").attr("class", "end-label").attr("x", width + 6).attr("y", y(val(last))).attr("dy", "0.35em")
        .attr("fill", areaColour(a)).text(`${a === "Major Cities" ? "Cities" : a} ${signed(ch)}`);
    }
  };

  /* ================= Months ================= */
  yearCtl("months");
  // Same calendar heatmap as the Over time page: one row per year, one cell per month, cividis colour.
  // Picking a year outlines that row; April 2020 (the lowest month) is always outlined in pink.
  draw.months = function () {
    const sel = "#chart-months";
    const { year } = f.months;
    const years = YEARS;
    const narrow = widthOf(sel) < 300;
    const { svg, g, width, height } = makeSvg(sel, { height: 250, margin: { top: 18, right: 4, bottom: 4, left: 36 } });
    const x = d3.scaleBand(d3.range(1, 13), [0, width]).padding(0.08);
    const y = d3.scaleBand(years, [0, height]).padding(0.1);
    const colour = d3.scaleSequential(colours.sequential).domain(d3.extent(months, (d) => d.Hospitalisations));
    const lowest = d3.least(months, (d) => d.Hospitalisations);
    svg.attr("aria-label", `Heatmap of hospitalisations for each month from 2011 to 2021. Lowest: ${MONTHS[lowest.month_num - 1]} ${lowest.Year}.`);
    g.selectAll("text.m").data(d3.range(1, 13)).join("text").attr("class", "lab m")
      .attr("x", (m) => x(m) + x.bandwidth() / 2).attr("y", -6).attr("text-anchor", "middle").text((m) => MONTHS[m - 1][0]);
    g.selectAll("text.y").data(years).join("text").attr("class", "lab y")
      .attr("x", -6).attr("y", (yr) => y(yr) + y.bandwidth() / 2).attr("dy", "0.35em").attr("text-anchor", "end")
      .attr("font-weight", (yr) => (yr === year ? 700 : null)).text((yr) => (narrow ? `'${String(yr).slice(2)}` : yr));
    const cells = g.selectAll("rect.cell").data(months).join("rect").attr("class", "cell")
      .attr("x", (d) => x(d.month_num)).attr("y", (d) => y(d.Year)).attr("width", x.bandwidth()).attr("height", y.bandwidth()).attr("rx", 2)
      .attr("fill", (d) => colour(d.Hospitalisations)).attr("opacity", (d) => (year == null || d.Year === year ? 1 : 0.35));
    interactive(cells, (d) => {
      const avg = d3.mean(months.filter((o) => o.month_num === d.month_num), (o) => o.Hospitalisations);
      const diff = d.Hospitalisations / avg - 1;
      return `<strong>${MONTHS[d.month_num - 1]} ${d.Year}</strong><br>${fmt.number(d.Hospitalisations)} hospitalisations<br>${diff >= 0 ? "+" : ""}${Math.round(diff * 100)}% vs the average ${MONTHS[d.month_num - 1]}`;
    });
    g.append("rect").attr("x", x(lowest.month_num) - 2).attr("y", y(lowest.Year) - 2).attr("width", x.bandwidth() + 4).attr("height", y.bandwidth() + 4)
      .attr("rx", 3).attr("fill", "none").attr("stroke", colours.highlight).attr("stroke-width", 2.5).attr("pointer-events", "none");
    const r = months.filter(inYear(year));
    const n = year == null ? years.length : 1;
    const avg = d3.range(1, 13).map((m) => ({ m, v: d3.sum(r.filter((d) => d.month_num === m), (d) => d.Hospitalisations) / n }));
    const top = d3.greatest(avg, (d) => d.v);
    const low = d3.least(avg, (d) => d.v);
    d3.select("#card-months-note").text(`Pink box: ${MONTHS[lowest.month_num - 1]} ${lowest.Year}, the lowest month (COVID-19). ${yearText(year)}: busiest ${MONTHS[top.m - 1]}, quietest ${MONTHS[low.m - 1]}.`);
  };

  /* ================= First Nations ================= */
  yearCtl("fn", "from", "From");
  yearCtl("fn", "to", "To");
  measureCtl("fn");
  // Same index lines as the Who page: both groups start at 100 in the From year.
  draw.fn = function () {
    fixRange("fn");
    d3.selectAll("#fn-controls select").each(function (d, i) { this.value = i === 0 ? f.fn.from : f.fn.to; });
    const { from, to, measure } = f.fn;
    const sel = "#chart-fn";
    d3.select(sel).selectAll("*").remove();
    if (from === to) { d3.select("#card-fn-off").text("Pick two different years to see growth."); return; }
    d3.select("#card-fn-off").text("");
    const GROUPS = ["First Nations people", "Non-Indigenous"];
    const colour = (gr) => (gr === GROUPS[0] ? colours.highlight : colours.muted);
    const series = GROUPS.map((group) => {
      const byYear = d3.rollups(fn.filter((d) => d.fn_status === group && d.Year >= from && d.Year <= to), (v) => d3.sum(v, (d) => d[measure]), (d) => d.Year)
        .sort((p, q) => p[0] - q[0]);
      const base = byYear[0][1];
      return { group, values: byYear.map(([Year, count]) => ({ group, Year, count, index: (count / base) * 100 })) };
    });
    const all = series.flatMap((x) => x.values);
    const { svg, g, width, height } = makeSvg(sel, { height: 230, margin: { top: 22, right: 96, bottom: 24, left: 36 } });
    svg.attr("aria-label", `Line chart of ${word(measure)} growth for First Nations and non-Indigenous people, ${from} to ${to}`);
    const x = d3.scaleLinear([from, to], [0, width]);
    const y = d3.scaleLinear([Math.min(80, d3.min(all, (d) => d.index)), Math.max(120, d3.max(all, (d) => d.index))], [height, 0]).nice();
    const ticks = to - from <= 3 ? d3.range(from, to + 1) : [from, Math.round((from + to) / 2), to];
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x).tickValues(ticks).tickFormat(d3.format("d")));
    g.append("g").call(d3.axisLeft(y).ticks(4));
    g.append("text").attr("class", "legend-title").attr("x", -28).attr("y", -10).text(`${from} = 100`);
    g.append("line").attr("class", "note-line").attr("x1", 0).attr("x2", width).attr("y1", y(100)).attr("y2", y(100));
    const line = d3.line().x((d) => x(d.Year)).y((d) => y(d.index));
    for (const sr of series.slice().reverse()) {
      g.append("path").datum(sr.values).attr("fill", "none").attr("stroke", colour(sr.group)).attr("stroke-width", sr.group === GROUPS[0] ? 2.5 : 2).attr("d", line);
      const dots = g.selectAll(null).data(sr.values).join("circle").attr("cx", (d) => x(d.Year)).attr("cy", (d) => y(d.index)).attr("r", 3).attr("fill", colour(sr.group));
      interactive(dots, (d) => `<strong>${short(d.group)}, ${d.Year}</strong><br>${fmt.number(d.count)} ${word(measure)}<br>Index ${Math.round(d.index)} (${from} = 100)`);
    }
    // End labels, pushed apart if the lines finish close together
    const ends = series.map((sr) => { const l = sr.values[sr.values.length - 1]; return { group: sr.group, y: y(l.index), change: l.index / 100 - 1 }; })
      .sort((p, q) => p.y - q.y);
    if (ends[1].y - ends[0].y < 30) { const mid = (ends[0].y + ends[1].y) / 2; ends[0].y = mid - 15; ends[1].y = mid + 15; }
    for (const e of ends) {
      g.append("text").attr("class", "end-label").attr("x", width + 6).attr("y", e.y - 7).attr("dy", "0.35em").attr("fill", colour(e.group)).text(short(e.group));
      g.append("text").attr("class", "end-label").attr("x", width + 6).attr("y", e.y + 7).attr("dy", "0.35em").attr("fill", colour(e.group)).text(signed(e.change));
    }
  };

  /* ---------------- Draw everything ---------------- */
  function drawAll() {
    tooltip.hide();
    Object.values(draw).forEach((fnc) => fnc());
  }
  drawAll();
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawAll, 150);
  });
})();
