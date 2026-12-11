const { createApp, ref, computed, onMounted, onBeforeUnmount } = Vue;

const SAMPLE = "68 0E 00 00 00 00 01 01 03 00 0B 00 F3 03 00 01";

// pulsegrid-01 现场报文 PG-APCI-01：长度字节 0x2A=42，其后实际只有 14 字节。
const PG_APCI_01 = "68 2A 00 00 00 00 01 01 03 00 0B 00 F3 03 00 01";

function readDetail(payload) {
  if (!payload) return "请求失败";
  if (typeof payload.detail === "string") return payload.detail;
  return "请求格式不对";
}

createApp({
  setup() {
    const token = ref(sessionStorage.getItem("pulsegrid.token") || "");
    const badge = ref("grid01");
    const pin = ref("grid01");
    const me = ref(null);
    const stations = ref([]);
    const inbox = ref([]);
    const telemetry = ref([]);
    const quarantine = ref([]);
    const links = ref([]);
    const frames = ref([]);
    const consistency = ref(null);
    const route = ref({
      task_id: "pulsegrid-01",
      chosen: "B",
      name: "乙路径 · 虚报帧精准剥离入隔离廊",
      locked: true,
      mixing_allowed: false,
    });
    const batchNo = ref("");
    const hexBody = ref("");
    const note = ref("");
    const selected = ref("");
    const clock = ref("");
    const error = ref("");
    const busy = ref(false);
    let clockTimer = 0;
    let pollTimer = 0;

    const signedIn = computed(() => Boolean(token.value && me.value));
    const selectedBay = computed(() => {
      for (const station of stations.value) {
        for (const bay of station.bays) {
          if (bay.code === selected.value) return { station, bay };
        }
      }
      return null;
    });
    const visibleTelemetry = computed(() => {
      const bay = selected.value;
      if (!bay) return telemetry.value;
      return telemetry.value.filter((row) => row.bay_code === bay);
    });
    const visibleQuarantine = computed(() => quarantine.value);
    const linkHint = computed(() => {
      const found = selectedBay.value;
      if (!found) return "未选间隔时，启动帧记到链路广播";
      return `当前公共地址 ${found.station.common_addr} · ${found.station.link_phase}`;
    });

    // —— pulsegrid-01 三面板同源派生状态 ——
    const lcEvents = computed(() => consistency.value?.surfaces?.length_check?.apci_len_events ?? 0);
    const telRows = computed(() => consistency.value?.surfaces?.telemetry?.rows ?? telemetry.value.length);
    const leakCount = computed(() => (consistency.value?.surfaces?.telemetry?.apci_len_leaks || []).length);
    const phaseBars = computed(() => consistency.value?.link_phase || []);
    const hasApciAlarm = computed(() => lcEvents.value > 0);
    const phaseSummary = computed(() => {
      const bars = phaseBars.value;
      if (!bars.length) return "核对中";
      const bad = bars.filter((b) => !b.kit_complete).length;
      return bad ? `${bad} 个厂站告警` : "全部齐套";
    });
    const globalText = computed(() =>
      consistency.value ? consistency.value.global.verdict : "三面板同源核对中…",
    );
    function surfaceClass(key) {
      const state = consistency.value?.surfaces?.[key]?.state;
      if (state === "ok") return "chip-ok";
      if (state === "leak") return "chip-leak";
      if (state === "alarm" || state === "evidence") return "chip-alarm";
      return "chip-muted";
    }

    function tick() {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      clock.value = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    }

    async function api(path, options) {
      const headers = Object.assign({ "Content-Type": "application/json" }, (options && options.headers) || {});
      if (token.value) headers.Authorization = `Bearer ${token.value}`;
      const response = await fetch(path, Object.assign({}, options, { headers }));
      const text = await response.text();
      let payload = {};
      if (text) {
        try { payload = JSON.parse(text); } catch (err) { payload = { detail: text }; }
      }
      if (response.status === 401) {
        logout();
        throw new Error(readDetail(payload));
      }
      if (!response.ok) throw new Error(readDetail(payload));
      return payload;
    }

    async function refresh() {
      const [yard, box, tel, quar, board] = await Promise.all([
        api("/api/stream/yard"),
        api("/api/stream/inbox"),
        api("/api/ledger/telemetry"),
        api("/api/ledger/quarantine"),
        api("/api/ledger/link-board"),
      ]);
      stations.value = yard.stations || [];
      inbox.value = box.rows || [];
      telemetry.value = tel.rows || [];
      quarantine.value = quar.rows || [];
      links.value = board.rows || [];
      // 同源一致性与路线声明为增强面，失败不应拖垮主五区刷新。
      const [cons, routeBody] = await Promise.all([
        api("/api/ledger/consistency").catch(() => null),
        api("/api/stream/route").catch(() => null),
      ]);
      if (cons) consistency.value = cons;
      if (routeBody) route.value = routeBody;
    }

    async function enter() {
      error.value = "";
      busy.value = true;
      try {
        const session = await api("/api/gate/login", {
          method: "POST",
          body: JSON.stringify({ badge: badge.value.trim(), pin: pin.value }),
        });
        token.value = session.token;
        sessionStorage.setItem("pulsegrid.token", session.token);
        me.value = await api("/api/gate/me");
        await refresh();
      } catch (err) {
        error.value = err.message || "登录失败";
      } finally {
        busy.value = false;
      }
    }

    function logout() {
      token.value = "";
      me.value = null;
      consistency.value = null;
      sessionStorage.removeItem("pulsegrid.token");
    }

    function chooseBay(station, bay) {
      selected.value = selected.value === bay.code ? "" : bay.code;
      if (!note.value.includes("公共地址")) {
        note.value = `公共地址${station.common_addr}`;
      }
    }

    function fillSample() {
      hexBody.value = SAMPLE;
      if (!batchNo.value) batchNo.value = "手输-接地刀";
      const found = selectedBay.value;
      note.value = found ? `公共地址${found.station.common_addr}` : "公共地址11";
    }

    // 一键复现任务现场报文 PG-APCI-01：填好后立即走乙路径入册台。
    async function reproducePg() {
      error.value = "";
      batchNo.value = "PG-APCI-01";
      hexBody.value = PG_APCI_01;
      note.value = "现场报文 PG-APCI-01 · 夜班巡检 · 公共地址11";
      await ingest();
    }

    async function preview() {
      error.value = "";
      busy.value = true;
      try {
        const result = await api("/api/stream/preview", {
          method: "POST",
          body: JSON.stringify({ hex_body: hexBody.value, note: note.value }),
        });
        frames.value = result.frames || [];
      } catch (err) {
        error.value = err.message || "预览失败";
      } finally {
        busy.value = false;
      }
    }

    async function ingest() {
      error.value = "";
      if (!hexBody.value.trim()) {
        error.value = "请先填入十六进制报文";
        return;
      }
      busy.value = true;
      try {
        const result = await api("/api/stream/ingest", {
          method: "POST",
          body: JSON.stringify({
            batch_no: batchNo.value.trim() || "手输批次",
            hex_body: hexBody.value,
            note: note.value,
          }),
        });
        frames.value = result.frames || [];
        await refresh();
      } catch (err) {
        error.value = err.message || "入册失败";
      } finally {
        busy.value = false;
      }
    }

    function showRow(row) {
      frames.value = [{
        index: row.frame_index,
        kind: "I",
        disposition: row.reason_code ? "quarantine" : "ledger",
        summary: row.value_text || row.reason_text,
        reason_code: row.reason_code || "",
        reason_text: row.reason_text || "",
        type_name: row.type_name || "",
        cot_name: row.cot_name || "",
        ioa: row.ioa,
        hex_slice: row.hex_slice || "",
        objects: [],
      }];
    }

    onMounted(async () => {
      tick();
      clockTimer = setInterval(tick, 1000);
      pollTimer = setInterval(() => {
        if (token.value && me.value && !busy.value) {
          refresh().catch(() => {});
        }
      }, 4000);
      if (!token.value) return;
      try {
        me.value = await api("/api/gate/me");
        await refresh();
      } catch (err) {
        error.value = err.message || "";
      }
    });
    onBeforeUnmount(() => {
      clearInterval(clockTimer);
      clearInterval(pollTimer);
    });

    return {
      badge, pin, me, stations, inbox, telemetry, quarantine, links, frames,
      consistency, route, batchNo, hexBody, note, selected, clock, error, busy,
      signedIn, visibleTelemetry, visibleQuarantine, linkHint, selectedBay,
      lcEvents, telRows, leakCount, phaseBars, hasApciAlarm, phaseSummary, globalText,
      surfaceClass,
      enter, logout, chooseBay, fillSample, preview, ingest, reproducePg, showRow,
    };
  },
  template: `
    <div v-if="!signedIn" id="page-login" data-testid="page-login" class="login-layer">
      <form class="login-card" @submit.prevent="enter">
        <span class="page-tag">交付页 ① 登录条</span>
        <h1>脉冲网远动调度台</h1>
        <p>IEC 60870-5-104 · 变电站夜班巡检 · 工牌进入当班</p>
        <div class="route-note" data-testid="login-route">
          处置路线：{{ route.chosen || 'B' }} · {{ route.name }}（{{ route.locked ? '已锁定' : '' }}，不与甲路径混用）
        </div>
        <label>工牌<input v-model="badge" autocomplete="username" data-testid="badge-input"/></label>
        <label>口令<input v-model="pin" type="password" autocomplete="current-password" data-testid="pin-input"/></label>
        <button class="primary" :disabled="busy" data-testid="login-btn">进入调度台</button>
        <div class="error" data-testid="login-error">{{ error }}</div>
        <div class="muted demo-hint">值班工牌 grid01 / 口令 grid01（青浦变夜班）</div>
      </form>
    </div>
    <div v-else class="console">
      <header class="status" id="login-bar" data-testid="login-bar">
        <div class="brand">
          <div class="brand-line">
            <span class="page-tag">① 登录条</span>
            <strong>脉冲网远动调度台</strong>
            <span class="route-badge" :class="{ alarm: hasApciAlarm }" data-testid="route-badge">
              路线{{ route.chosen || 'B' }} · APCI虚报精准剥离隔离
            </span>
          </div>
          <span>{{ me.display }} · {{ me.shift_name }} · {{ me.bay_scope }} · {{ clock }}</span>
        </div>
        <div class="pills">
          <span class="pill" data-testid="tel-count">遥测 {{ telemetry.length }}</span>
          <span class="pill" :class="{ 'pill-alarm': hasApciAlarm }" data-testid="quar-count">隔离 {{ quarantine.length }}</span>
          <span class="pill" data-testid="link-count">链路 {{ links.length }}</span>
        </div>
        <button @click="logout" data-testid="logout-btn">交班</button>
      </header>

      <div class="sync-bar" id="sync-bar" data-testid="sync-bar">
        <nav class="pagenav" aria-label="交付五页">
          <a href="#login-bar">①登录条</a>
          <a href="#page-bay-tree">②间隔树</a>
          <a href="#page-frame-desk">③帧入册台</a>
          <a href="#page-quarantine">④隔离廊</a>
          <a href="#page-telemetry">⑤遥测册</a>
        </nav>
        <div class="sync-chips">
          <span class="chip" :class="surfaceClass('length_check')" data-testid="surface-length">
            长度校验面 · APCI_LEN {{ lcEvents }}
          </span>
          <span class="chip" :class="surfaceClass('telemetry')" data-testid="surface-ledger">
            遥测册 · {{ telRows }} 行 · 脏数 {{ leakCount }}
          </span>
          <span class="chip" :class="surfaceClass('link_phase_bar')" data-testid="surface-phase">
            链路相位条 · {{ phaseSummary }}
          </span>
          <span class="chip chip-global" :class="consistency && consistency.global.green ? 'chip-ok' : 'chip-alarm'" data-testid="global-verdict">
            {{ globalText }}
          </span>
        </div>
      </div>

      <aside class="bay" id="page-bay-tree" data-testid="page-bay-tree">
        <h2>② 间隔树</h2>
        <div v-for="station in stations" :key="station.code" class="station-block">
          <div class="tree-station">{{ station.name }} · 公共地址 {{ station.common_addr }} · {{ station.link_phase }}</div>
          <div v-for="bay in station.bays" :key="bay.code" class="tree-bay" :class="{active: selected===bay.code}" @click="chooseBay(station, bay)" data-testid="bay-node">
            {{ bay.name }} · {{ bay.voltage_kv }}kV
            <div v-for="point in bay.points" :key="point.ioa" class="tree-point">{{ point.ioa }} {{ point.name }}</div>
          </div>
        </div>
      </aside>

      <section class="center">
        <div class="pane" id="page-frame-desk" data-testid="page-frame-desk">
          <h2>③ 帧入册台 · 字节入流</h2>
          <div class="form">
            <div class="rowline">
              <input class="grow" v-model="batchNo" placeholder="批次号" data-testid="batch-no"/>
              <button @click="fillSample" data-testid="sample-btn">填入接地刀样例</button>
              <button class="danger-btn" data-testid="pg-apci-01-btn" @click="reproducePg">复现 PG-APCI-01</button>
            </div>
            <textarea v-model="hexBody" placeholder="68 开头的 104 十六进制" data-testid="hex-input"></textarea>
            <input v-model="note" placeholder="备注，可写公共地址11" data-testid="note-input"/>
            <div class="muted">{{ linkHint }}</div>
            <div class="route-line">路线乙（锁定一走到底）：APCI 长度虚报的畸形帧精准剥离进隔离廊留证计数；同批长度吻合的合规帧照常入遥测册；双册分账，绝不混用甲路径连坐。</div>
            <div class="rowline">
              <button :disabled="busy" @click="preview" data-testid="preview-btn">预览裁决</button>
              <button class="primary" :disabled="busy" @click="ingest" data-testid="ingest-btn">送入入册</button>
            </div>
            <div class="error" data-testid="form-error">{{ error }}</div>
            <div class="muted">最近入箱 {{ inbox.length }} 批（点击遥测/隔离行可回看证据）</div>
            <div v-for="row in inbox" :key="row.id" class="tree-point inbox-line">{{ row.batch_no }} · {{ row.frame_count }} 帧 · {{ row.note }}</div>
          </div>
        </div>
        <div class="pane" id="page-decode" data-testid="page-decode">
          <h2>即时译码 · 裁决证据</h2>
          <div class="decode">
            <div v-if="!frames.length" class="empty">预览或入册后，帧裁决显示在这里。可点「复现 PG-APCI-01」看虚报帧如何被剥离。</div>
            <article v-for="frame in frames" :key="frame.index" class="frame" :data-disposition="frame.disposition">
              <div :class="frame.disposition === 'quarantine' ? 'bad' : (frame.disposition === 'link' ? 'linkish' : 'ok')">
                #{{ frame.index }} {{ frame.kind }} · {{ frame.disposition === 'ledger' ? '入册' : (frame.disposition === 'link' ? '链路' : '隔离') }}
                <span v-if="frame.reason_code" class="code-tag">{{ frame.reason_code }}</span>
              </div>
              <div>{{ frame.summary }}</div>
              <div class="muted" v-if="frame.type_name">{{ frame.type_name }} · {{ frame.cot_name }} · IOA {{ frame.ioa }}</div>
              <div class="bad" v-if="frame.reason_text">{{ frame.reason_text }}</div>
              <div class="hex" v-if="frame.hex_slice">{{ frame.hex_slice }}</div>
            </article>
          </div>
        </div>
      </section>

      <section class="dock">
        <div class="dock-col" id="page-telemetry" data-testid="page-telemetry">
          <h2>⑤ 遥测册 <span class="h2-count" data-testid="telemetry-heading-count">{{ visibleTelemetry.length }}</span></h2>
          <table>
            <thead><tr><th>批次</th><th>间隔</th><th>点号</th><th>值</th><th>品质</th></tr></thead>
            <tbody>
              <tr v-for="row in visibleTelemetry" :key="row.id" @click="showRow(row)" data-testid="telemetry-row">
                <td class="batch-cell">{{ row.batch_no }}</td>
                <td>{{ row.bay_code }}</td>
                <td>{{ row.ioa }}</td>
                <td>{{ row.value_text }}</td>
                <td>{{ row.quality }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="!visibleTelemetry.length" class="empty">这一侧还没有入册值；APCI 虚报帧不会被拖进遥测台账。</div>
        </div>
        <div class="dock-col" id="page-quarantine" data-testid="page-quarantine">
          <h2>④ 隔离廊 <span class="h2-count bad" data-testid="quarantine-heading-count">{{ visibleQuarantine.length }}</span></h2>
          <table>
            <thead><tr><th>批次</th><th>原因码</th><th>CA</th><th>说明</th></tr></thead>
            <tbody>
              <tr v-for="row in visibleQuarantine" :key="row.id" @click="showRow(row)" data-testid="quarantine-row" :class="{alarmrow: row.reason_code === 'APCI_LEN'}">
                <td class="batch-cell">{{ row.batch_no }}</td>
                <td class="bad">{{ row.reason_code }}</td>
                <td>{{ row.common_addr === null || row.common_addr === undefined ? '—' : row.common_addr }}</td>
                <td class="reason-cell">{{ row.reason_text }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="!visibleQuarantine.length" class="empty">隔离廊是空的。</div>
          <div class="muted evidence-hint">点击隔离行，在「即时译码」查看原始报文 hex 证据。</div>
        </div>
        <div class="dock-col" id="page-phase-bar" data-testid="page-phase-bar">
          <h2>链路相位条</h2>
          <div class="phase-bars" data-testid="link-phase-bar">
            <div v-for="bar in phaseBars" :key="bar.common_addr" class="phase-seg" :class="bar.kit_complete ? 'phase-ok' : 'phase-alarm'" data-testid="phase-seg">
              <div class="phase-seg-name">{{ bar.station_name }} · CA{{ bar.common_addr }}</div>
              <div class="phase-seg-state"><span class="phase-dot"></span>{{ bar.phase_bar }}</div>
              <div class="muted phase-seg-meta">传输相位 {{ bar.transport_phase }} · I帧 {{ bar.i_frames }} · APCI虚报 {{ bar.apci_len_faults }}</div>
            </div>
            <div v-if="!phaseBars.length" class="empty">链路相位条核对中…</div>
          </div>
          <table class="link-table">
            <thead><tr><th>对端</th><th>传输相位</th><th>齐套判定</th><th>待收</th><th>积压</th></tr></thead>
            <tbody>
              <tr v-for="row in links" :key="row.common_addr" data-testid="link-row">
                <td>{{ row.peer_name }}</td>
                <td>{{ row.phase }}</td>
                <td :class="row.kit_complete ? 'ok' : 'bad'" data-testid="kit-cell">{{ row.phase_bar || '齐套' }}</td>
                <td>{{ row.expected_ns }}</td>
                <td>{{ row.unacked }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `,
}).mount("#app");
