// ─────────────────────────────────────────────
// Hand Lasso — 웹캠에서 사람을 자동으로 오려 스티커 만들기
//
// [홈] 카메라 화면
//   잘릴 영역을 다음 스티커 테두리 색 점선으로 계속 보여줌 (P로 켜기/끄기)
//   Enter : 3초 카운트다운 → 사람을 실루엣대로 오려서 스티커로 → 보드로 이동
//   카운트다운 중 Esc : 취소
//           (MediaPipe 셀피 분할 모델)
//
// [시작] 나영 · 도희 · 민서 · 민솔 · 재인 중 한 명 고르기 (U 키로 다시 고르기)
//   사람마다 스티커 테두리 색이 정해져 있음
//   스티커는 Supabase(공용 저장소)에 저장돼서 다섯 명이 같이 봄
//
// [보드] 흰 화면 — 오늘 만든 다섯 명의 스티커가 다 보임 (옮기기·편집은 내 것만)
//                왼손 / 오른손 구분
//   왼손 : 엄지와 검지 사이 간격 = 새 캡처의 크기 / 손 기울기 = 각도
//   오른손 꼬집기 : 새 캡처가 손을 따라다님
//   오른손 풀기 : 그 자리에 붙음 (배치 완료)
//   붙인 스티커 위에서 오른손 꼬집기 : 다시 떼어서 옮기기 (왼손 크기 조절도 다시 됨)
//   스티커를 마우스로 클릭 : 메뉴 → 텍스트 / 삭제
//
// [콜렉트북] 오늘이 아닌 날 만든 스티커가 자동으로 모이는 곳
//   5개씩 한 줄, 스크롤 / 맨 아래가 가장 최근 (처음 열면 맨 아래부터)
//   스티커 클릭 : 크게 보기 (날짜 + 텍스트) / 아무 곳이나 클릭하거나 Esc : 닫기
//   스티커 끌기 : 다른 창(인스타 DM, 카톡, 바탕화면 등)에 놓으면 PNG 사진으로 들어감
//
// 공통
//   오른쪽 위 "보드" 버튼 (또는 B) : 보드 ↔ 홈 전환
//   오른쪽 위 "콜렉트북" 버튼 (또는 K) : 콜렉트북 ↔ 홈 전환
//   S : 마지막 캡처를 PNG(투명 배경)로 저장
//   C 두 번 : 캡처 전부 지우기 (저장된 것까지)
//   D : 상태 표시 켜기/끄기
//   캡처는 브라우저(IndexedDB)에 저장돼서 새로고침해도 남아 있음
// ─────────────────────────────────────────────

// 카메라 영상 크기 — 카메라가 실제로 보내주는 크기를 읽어서 씀
let CAM_W = 1280;
let CAM_H = 720;

const TARGET_FPS = 30; // 초당 그리는 횟수 (무거우면 24, 부드럽게는 60)
const AUTO_SAVE = false; // 캡처할 때마다 PNG 자동 다운로드
let debug = true;

// ── 조절할 수 있는 값들 ──────────────────────
const PINCH_ON = 0.28; // 꼬집기 시작 (손 크기 대비, 작을수록 꽉 붙여야 함)
const PINCH_OFF = 0.42; // 꼬집기 끝
const SMOOTHING = 0.6; // 커서 손떨림 보정 (선 모양과는 관계없음)
const LOST_FRAMES = 10; // 손 인식이 이 프레임 수만큼 끊겨도 그대로 유지

// ── 왼손 크기 조절 ───────────────────────────
// 엄지-검지 간격(손 크기 대비 비율)을 캡처 배율로 바꿈
const SIZE_RATIO_MIN = 0.15; // 이 간격 이하면 → SCALE_MIN
const SIZE_RATIO_MAX = 1.1; //  이 간격 이상이면 → SCALE_MAX
const SCALE_MIN = 0.1; // 10%
const SCALE_MAX = 1.2; // 120%
const SCALE_SMOOTH = 0.25; // 크기 변화 부드러움 (작을수록 천천히)

// ── 왼손 기울기 → 스티커 각도 ─────────────────
const ROT_DEAD = 10; // 이 각도(°)보다 덜 기울이면 똑바로 (0°)
const ROT_MAX = 90; // 최대 회전 각도 (°)
const ROT_SMOOTH = 0.25; // 각도 변화 부드러움

// 왼손/오른손이 반대로 인식되면 true ↔ false 바꾸기
const SWAP_HANDS = true;

// ── 캡처 테두리 ──────────────────────────────
const BORDER_WEIGHT = 6; // 테두리 두께 (화면 기준 px)
const BORDER_COLORS = ["#78FF4E", "#2511F5", "#AF61F6", "#EE6E3B", "#FBF259"];

let video;
let handPose;
let hands = [];
let modelReady = false;

// 손별 상태 (키: "Left" / "Right")
const handState = {
  Left: { info: null, pen: null, pinched: false, lost: 999 },
  Right: { info: null, pen: null, pinched: false, lost: 999 },
};

// 캡처
// { id, img, data, x, y, w, h, pts, polys, col, cx, cy, sc, placed }
//   x,y,w,h = 원래 오려낸 위치 / cx,cy = 보드 위 중심 / sc = 배율
//   polys = 외곽선들 (떨어진 사람이 여럿이면 여러 개) / pts = 첫 번째 외곽선 (예전 형식 호환)
let captures = [];
let activeCap = null; // 보드에서 배치 중인 새 캡처
let grabbing = false; // 오른손이 잡고 있는지
let grabOffset = { x: 0, y: 0 }; // 다시 집을 때 손과 스티커 중심 사이 거리
let prevRightPinched = false;
let menu = null; // 마우스 메뉴 { cap, x, y }
const MENU = { w: 112, h: 40 };
let flash = 0;
let hint = "";
let hintTime = 0;
let hintDur = 0;

// ── 사용자 ──────────────────────────────────
// id는 저장소 파일 이름에 쓰여서 영문으로
// pin = 비밀번호(생일 4자리)를 그대로 적지 않고 바꿔 둔 값 (SHA-256 of "sidiker:아이디:비밀번호")
//   코드가 GitHub에 올라가도 생일이 그대로 보이지 않게
const USERS = [
  {
    id: "nayoung",
    name: "나영",
    col: "#AF61F6",
    pin: "c61f5f56fbe500d9c662226bd11a3233c69a2e1198fec85f598ed4e4dbcc3846",
  }, // 보라
  {
    id: "dohee",
    name: "도희",
    col: "#EE6E3B",
    pin: "dd8a621b06c25e474147ba07ab182a0dcc73d36608f4ed91fc902069a0884cef",
  }, // 주황
  {
    id: "minseo",
    name: "민서",
    col: "#FBF259",
    pin: "5a6cb2f3dacdcb9936ed7bd3afe39f7ef87c3ac82fc0cf738cba40ff9605369d",
  }, // 노랑
  {
    id: "minsol",
    name: "민솔",
    col: "#2511F5",
    pin: "9d5425a5d94979f153293477ae8fbca8b9a6c93eaa77ee5d29610fa1047cd8d1",
  }, // 파랑
  {
    id: "jaein",
    name: "재인",
    col: "#78FF4E",
    pin: "016bfac8300494c156dac4573e59c6fcd53d8999c451d40e18b7a296d79c9b72",
  }, // 연두
];
let me = null; // 지금 고른 사람 id

function userOf(id) {
  return USERS.find((u) => u.id === id) || USERS[0];
}
function userColor(id) {
  return userOf(id).col;
}
function canEdit(c) {
  return !!me && c.owner === me;
}

let mode = "pick"; // "pick" = 사람 고르기, "home" = 카메라, "board" = 오늘 스티커, "book" = 콜렉트북, "settings" = 설정
const BTN = { h: 40, margin: 24, gap: 8 };
const BUTTONS = [
  { key: "board", label: "보드", w: 88 },
  { key: "book", label: "콜렉트북", w: 112 },
];

// 콜렉트북
let bookScroll = 0; // 지금 화면에 보이는 스크롤 위치
let bookScrollTarget = 0; // 휠로 가려는 위치 (bookScroll이 부드럽게 따라감)
const BOOK_SCROLL_EASE = 0.35; // 따라가는 빠르기 (1이면 바로)
let detail = null; // 크게 보고 있는 스티커
const DETAIL_TOP_GAP = 28; // 크게 보기: 로고·버튼 줄 아래로 띄우는 거리 (px)
const DETAIL_VEIL = 200; // 크게 보기 뒤 배경을 하얗게 가리는 정도 (0 = 안 가림)

function preload() {
  handPose = ml5.handPose({ maxHands: 2 });
}

function setup() {
  createCanvas(windowWidth, windowHeight);
  pixelDensity(2);
  frameRate(TARGET_FPS); // 초당 30번만 그림 (60번 → 절반으로, 화면 변화는 거의 같음)

  video = createCapture({
    video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.hide();

  modelReady = true;
  startHandLoop(); // 손 인식: 홈·보드에서만, 초당 HAND_HZ번

  initStorage(); // Supabase 연결 (설정 안 돼 있으면 이 브라우저에만 저장)

  // 스크롤이 바깥 페이지로 새지 않게
  //   (크롬은 기본으로 휠을 막지 못하게 해 둬서, 창이 작아 바깥 페이지(과제 메뉴 등)가
  //    스크롤될 수 있으면 앱과 바깥이 같이 움직이며 스크롤이 먹통처럼 느껴짐)
  document.documentElement.style.overscrollBehavior = "none";
  document.body.style.overscrollBehavior = "none";
  // 과제 메뉴 페이지 안(틀, iframe)에서 열렸을 때:
  //   사파리는 클릭 뒤에 스크롤을 앱이 아니라 바깥 페이지로 보내 버리는 경우가 있음
  //   → 바깥 페이지(같은 주소라 접근 가능)에서도 스크롤을 받아, 마우스가 앱 위에 있으면 앱을 스크롤
  try {
    const frame = window.frameElement;
    if (frame && window.parent && window.parent !== window) {
      window.parent.addEventListener(
        "wheel",
        (e) => {
          const r = frame.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            return;
          wheelDiag.parent = (wheelDiag.parent || 0) + 1;
          if (
            (mode === "book" && !detail) ||
            (mode === "settings" && settingsPanel)
          )
            e.preventDefault();
          scrollByWheel(e);
        },
        { passive: false },
      );
    }
  } catch (e) {
    // 다른 주소의 페이지 안이면 접근할 수 없음 — 그냥 넘어감
  }

  window.addEventListener(
    "wheel",
    (e) => {
      wheelDiag.n++;
      wheelDiag.dy = e.deltaY;
      wheelDiag.mode = e.deltaMode;
      wheelDiag.target = (e.target && e.target.tagName) || "?";
      if (
        (mode === "book" && !detail) ||
        (mode === "settings" && settingsPanel)
      )
        e.preventDefault();
      scrollByWheel(e);
    },
    { passive: false },
  );

  // 이 기기에서 전에 고른 사람이 있으면 바로 그 사람으로 시작 (로그인 유지)
  try {
    const saved = USERS.find((u) => u.id === localStorage.getItem(ME_KEY));
    if (saved) pickUser(saved);
  } catch (e) {}
  initSegmenters();

  // 캔버스는 글꼴을 미리 불러오지 않으면 다른 글꼴로 그려지니 Pretendard Bold를 먼저 받아둠
  document.fonts.load("700 20px Pretendard");
  // 로고는 Pretendard를 받은 뒤에 만들어야 글꼴이 맞음
  document.fonts
    .load("700 " + LOGO_SIZE * LOGO_RES + "px Pretendard")
    .then(buildLogo, buildLogo);
}

// 그리는 중에 오류가 한 번 나면 p5가 화면 갱신을 아예 멈춰서(스크롤·버튼 전부 먹통)
//   → 오류가 나도 다음 프레임은 계속 그리고, 무슨 오류인지 화면에 잠깐 띄움
let lastDrawError = "";
// 스크롤 기록 (문제가 생기면 확인용)
const wheelDiag = { n: 0, p5n: 0, dy: 0, mode: 0, target: "" };
function draw() {
  try {
    drawFrame();
  } catch (e) {
    console.error(e);
    const msg = String((e && e.message) || e);
    if (msg !== lastDrawError) {
      lastDrawError = msg;
      showHint("오류: " + msg.slice(0, 60), 5000);
    }
    try {
      drawingContext.restore(); // 자르기(clip) 등이 남아 있으면 풀어 줌
    } catch (e2) {}
  }
}

function drawFrame() {
  if (video.elt.videoWidth > 0) {
    CAM_W = video.elt.videoWidth;
    CAM_H = video.elt.videoHeight;
  }
  const v = viewTransform();

  updateHands();

  if (mode === "pick") {
    drawPicker();
    drawLogo();
    return;
  }

  if (mode === "board") {
    if (!finderOpen) updateBoard(); // 찾아보기 중엔 보드 손동작 멈춤
    drawBoard(v);
  } else if (mode === "finder") {
    background(255); // 찾아보기: 흰 화면 위에 웹캠·결과 종이 (아래 drawFinder)
  } else if (mode === "settings") {
    drawSettings(); // 설정: 보드 종이 위에 상태 + 로그아웃
  } else if (mode === "book") {
    drawBook();
    prevRightPinched = handState.Right.pinched;
  } else {
    if (!finderOpen) updatePreview(); // 찾아보기 중엔 오려내기 미리보기 멈춤
    drawHome(v);
    if (!finderOpen) drawPreview(v);
    prevRightPinched = handState.Right.pinched;
  }

  if (finderOpen) drawFinder(); // 찾아보기 창 (버튼보다 아래, 화면보다 위)
  drawButtons();
  drawUI();
  drawLogo();
  updateDragOverlay();
}

// ─────────────────────────────────────────────
// 손 인식 — 양손을 읽어서 Left / Right로 정리
// ─────────────────────────────────────────────
function readHand(h) {
  // 화면을 거울처럼 뒤집었으니 x 좌표도 뒤집기
  const ix = CAM_W - h.index_finger_tip.x;
  const iy = h.index_finger_tip.y;
  const tx = CAM_W - h.thumb_tip.x;
  const ty = h.thumb_tip.y;
  const handSize = dist(
    h.wrist.x,
    h.wrist.y,
    h.middle_finger_mcp.x,
    h.middle_finger_mcp.y,
  );
  // 손 기울기: 손목 → 가운데 손가락 뿌리 방향 (손가락이 위를 보면 0, 화면에서 오른쪽으로 기울이면 +)
  const tilt = Math.atan2(
    -(h.middle_finger_mcp.x - h.wrist.x),
    -(h.middle_finger_mcp.y - h.wrist.y),
  );
  let label = h.handedness === "Left" ? "Left" : "Right";
  if (SWAP_HANDS) label = label === "Left" ? "Right" : "Left";
  return {
    label,
    ix,
    iy,
    tx,
    ty,
    px: (ix + tx) / 2,
    py: (iy + ty) / 2,
    ratio: dist(ix, iy, tx, ty) / handSize,
    tilt,
    raw: h.keypoints, // 뒤집기 전 원래 좌표 21개 (손가락 모양 보강에 씀)
    size: handSize,
  };
}

function updateHands() {
  const found = hands.slice(0, 2).map(readHand);

  // 두 손이 같은 쪽으로 잡히면 화면 위치로 나눔 (화면 왼쪽 = 왼손)
  if (found.length === 2 && found[0].label === found[1].label) {
    found.sort((a, b) => a.px - b.px);
    found[0].label = "Left";
    found[1].label = "Right";
  }

  for (const label of ["Left", "Right"]) {
    const st = handState[label];
    const f = found.find((x) => x.label === label);
    if (!f) {
      // 잠깐 끊긴 건 무시하고, 오래 안 보이면 손을 뗀 것으로 처리
      st.lost++;
      if (st.lost > LOST_FRAMES) {
        st.info = null;
        st.pen = null;
        st.pinched = false;
      }
      continue;
    }
    st.lost = 0;
    st.info = f;
    if (!st.pen) st.pen = createVector(f.px, f.py);
    st.pen.x = lerp(st.pen.x, f.px, SMOOTHING);
    st.pen.y = lerp(st.pen.y, f.py, SMOOTHING);
    if (!st.pinched && f.ratio < PINCH_ON) st.pinched = true;
    else if (st.pinched && f.ratio > PINCH_OFF) st.pinched = false;
  }
}

function visibleLabels() {
  return ["Left", "Right"].filter((l) => handState[l].info);
}

// ─────────────────────────────────────────────
// 홈 — 카메라 화면
// ─────────────────────────────────────────────
const HOME_GUIDE_BOTTOM = 40; // 홈 안내 글씨: 화면 아래 끝에서 거리 (px)

function drawHome(v) {
  background(27);

  // 거울처럼 뒤집힌 웹캠 화면 (오려내는 중이면 그 순간 화면을 멈춰서 보여줌)
  push();
  translate(v.ox, v.oy);
  scale(v.s);
  translate(CAM_W, 0);
  scale(-1, 1);
  if (cutting && frozenFrame)
    drawingContext.drawImage(frozenFrame, 0, 0, CAM_W, CAM_H);
  else image(video, 0, 0, CAM_W, CAM_H);
  pop();

  // 아래 가운데 안내 (찾아보기와 같은 검은 띠) — 카운트다운·오려내는 중엔 숨김
  if (!cutting && countdownStart === null && !finderOpen) {
    drawDateBox(
      "Enter를 누르면 3초 뒤에 캡처돼요",
      width / 2,
      height - HOME_GUIDE_BOTTOM,
      PAPER_DATE_SIZE,
      PAPER_DATE_H,
      false,
    );
  }

  if (cutting) {
    noStroke();
    fill(0, 120);
    rect(0, 0, width, height);
    fill(255);
    textFont("Pretendard");
    textStyle(BOLD);
    textSize(22);
    textAlign(CENTER, CENTER);
    text("오려내는 중…", width / 2, height / 2);
    textStyle(NORMAL);
  }
}

// ─────────────────────────────────────────────
// 보드 — 왼손 크기 / 오른손 이동
// ─────────────────────────────────────────────
function updateBoard() {
  const L = handState.Left;
  const R = handState.Right;

  // 오른손이 막 꼬집었는지
  const rightJustPinched = R.pinched && !prevRightPinched;
  prevRightPinched = R.pinched;

  // 붙여둔 스티커 위에서 꼬집으면 다시 집기
  if (!activeCap && rightJustPinched && R.pen) {
    const B = boardView();
    const hit = stickerAt(B.x(R.pen.x), B.y(R.pen.y), true); // 내 스티커만 집을 수 있음
    if (hit) {
      activeCap = hit;
      hit.placed = false;
      bringToFront(hit);
      grabbing = true;
      grabOffset = { x: hit.cx - R.pen.x, y: hit.cy - R.pen.y };
      menu = null;
    }
  }

  if (!activeCap) {
    grabbing = false;
    return;
  }

  // 왼손: 엄지-검지 간격 → 크기
  if (L.info) {
    const target = map(
      L.info.ratio,
      SIZE_RATIO_MIN,
      SIZE_RATIO_MAX,
      SCALE_MIN,
      SCALE_MAX,
      true,
    );
    activeCap.sc = lerp(activeCap.sc, target, SCALE_SMOOTH);
    // 왼손 기울기 → 스티커 각도 (조금 기울인 건 무시해서 똑바로 붙이기 쉽게)
    let t = L.info.tilt;
    const dead = radians(ROT_DEAD);
    t = abs(t) < dead ? 0 : t - Math.sign(t) * dead;
    t = constrain(t, -radians(ROT_MAX), radians(ROT_MAX));
    activeCap.rot = lerp(activeCap.rot || 0, t, ROT_SMOOTH);
  }

  // 오른손: 꼬집으면 잡기, 따라다니기, 풀면 붙이기
  if (R.pinched && R.pen) {
    if (!grabbing) grabOffset = { x: 0, y: 0 }; // 새 캡처는 손 위치로 바로
    grabbing = true;
    activeCap.cx = R.pen.x + grabOffset.x;
    activeCap.cy = R.pen.y + grabOffset.y;
  } else if (grabbing) {
    grabbing = false;
    placeActive();
  }
}

function placeActive() {
  if (!activeCap) return;
  activeCap.placed = true;
  saveCapture(activeCap); // 위치·크기 갱신해서 다시 저장
  activeCap = null;
  showHint("붙였어요");
}

// ── 보드 좌표 ────────────────────────────────
//   스티커 크기는 "전체 화면일 때" 크기로 고정하고,
//   창이 좁아지면 스티커끼리의 간격(위치)만 좁혀서 맞춤
//   가로만: 창이 전체 화면 너비의 70%보다 좁아지면 더 좁히지 않고 양옆이 잘림
//   (스티커 위치 cx·cy는 카메라 좌표로 저장 — 다른 사람 화면 크기와 상관없이 같은 배치)
const BOARD_MIN_SCREEN = 0.7; // 가로: 전체 화면 너비의 70%까지 간격으로 맞춤

function boardView() {
  // 브라우저 창을 화면 가득 키웠을 때의 앱 크기 = 지금 크기 + (화면 크기 − 지금 브라우저 창 크기)
  //   (주소창·메뉴 같은 브라우저 부분은 빼고 계산 → 창을 최대로 키우면 줄어드는 게 없음)
  const scr = window.screen || {};
  const W0 = width + max(0, (scr.availWidth || 0) - (window.outerWidth || 0));
  const H0 =
    height + max(0, (scr.availHeight || 0) - (window.outerHeight || 0));
  const s0 = max(W0 / CAM_W, H0 / CAM_H); // 창을 최대로 했을 때 카메라 화면을 꽉 채우는 배율
  const ox0 = (W0 - CAM_W * s0) / 2,
    oy0 = (H0 - CAM_H * s0) / 2;
  // 화면(창)이 줄어든 만큼 스티커도 작아짐 — 창 높이 기준
  //   (창을 위아래로든 대각선으로든 줄이면 스티커 크기와 세로 위치가 같이 줄어듦)
  const k = min(1, height / H0);
  // 가로 위치(간격): 창 너비가 전체 화면의 70%가 될 때까지 간격만 좁히고, 더 좁으면 양옆이 잘림
  const we = max(width, W0 * BOARD_MIN_SCREEN);
  const kx = we / W0;
  const bx = (width - we) / 2;
  return {
    s: s0 * k, // 스티커 크기 배율
    x: (cx) => bx + kx * (ox0 + cx * s0),
    y: (cy) => k * (oy0 + cy * s0),
    ix: (X) => ((X - bx) / kx - ox0) / s0, // 화면 → 카메라 좌표
    iy: (Y) => (Y / k - oy0) / s0,
  };
}

// 보드에 붙어 있는 스티커: 크기·각도별로 한 번 그려 둔 그림을 붙임 (withBoardSticker 안에서 호출)
//   그려 둔 그림이 없거나 못 만들면 false → 원래 방식으로 그림
function drawBoardSprite(c, B) {
  const f = B.s * c.sc;
  const sp = boardSprite(c, f, c.rot || 0);
  if (!sp) return false;
  const ctx = drawingContext;
  // 지금 좌표계: 화면 위치로 옮기고 B.s배 한 상태 (c.cx, c.cy가 스티커 중심)
  ctx.save();
  ctx.translate(c.cx, c.cy);
  ctx.scale(1 / B.s, 1 / B.s); // 그림은 화면 px 기준으로 만들어 둠
  ctx.drawImage(sp.cv, -sp.R, -sp.R, sp.R * 2, sp.R * 2);
  ctx.restore();
  // 화면을 흐르는 빛 (지나가는 동안만)
  const p = shineProgress();
  if (p !== null) {
    push();
    translate(c.cx, c.cy);
    rotate(c.rot || 0);
    scale(c.sc);
    translate(-(c.x + c.w / 2), -(c.y + c.h / 2));
    drawShine(ctx, c, p);
    pop();
  }
  return true;
}

const boardSpriteCache = new Map();
function boardSprite(c, f, rot) {
  const src = c.img && (c.img.canvas || c.img.elt);
  if (!src) return null;
  const dpr = pixelDensity();
  const key = c.id + "|" + f.toFixed(4) + "|" + rot.toFixed(4) + "|" + dpr;
  let sp = boardSpriteCache.get(key);
  if (sp) return sp;
  // 돌려도 다 들어가는 정사각형 (반지름 R, 화면 px)
  const R = ceil(
    (Math.hypot(c.w, c.h) / 2) * f + BORDER_WEIGHT * 2 + SHADOW_BLUR * 2 + 8,
  );
  const cv = document.createElement("canvas");
  cv.width = cv.height = ceil(R * 2 * dpr);
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  ctx.scale(dpr, dpr);
  ctx.translate(R, R);
  ctx.rotate(rot);
  ctx.scale(f, f);
  ctx.translate(-(c.x + c.w / 2), -(c.y + c.h / 2));
  const path = () => {
    ctx.beginPath();
    for (const poly of outlinesOf(c)) {
      poly.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
    }
  };
  const bw = (BORDER_WEIGHT * 2) / f;
  stickerShadow(
    ctx,
    path,
    c.col,
    SHADOW_BLUR * dpr,
    SHADOW_OFFSET.x * dpr,
    SHADOW_OFFSET.y * dpr,
    STICKER_SHADOW,
    bw,
  );
  path();
  ctx.strokeStyle = c.col;
  ctx.lineWidth = bw;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, c.x, c.y, c.w, c.h);
  sp = { cv, R };
  if (boardSpriteCache.size > 80) freeCanvases(boardSpriteCache);
  boardSpriteCache.set(key, sp);
  return sp;
}

// 스티커 하나를 그 자리(화면 위치)에, 크기는 고정 배율로 그리기
function withBoardSticker(B, c, fn) {
  push();
  translate(B.x(c.cx), B.y(c.cy));
  scale(B.s);
  translate(-c.cx, -c.cy);
  fn();
  pop();
}

function drawBoard(v) {
  background(255);
  drawBookBackground(); // 보드 종이 (스티커는 이 위에 붙음)

  // 종이 밖으로 나간 부분은 안 보이게 잘라서 그림 (스티커 데이터는 그대로)
  const paper = bookRect();
  drawingContext.save();
  drawingContext.beginPath();
  drawingContext.rect(paper.x, paper.y, paper.w, paper.h);
  drawingContext.clip();

  const B = boardView();
  const one = (c, active) =>
    withBoardSticker(B, c, () => {
      withStickerRot(c, () => drawCaptionShadow(c, B.s, active && grabbing)); // 텍스트도 스티커의 일부 → 그림자를 같이 깔고
      // 붙어 있는 스티커는 미리 그려 둔 그림(스프라이트)으로 — 매 프레임 그림자 계산을 안 해서 가벼움
      if (active || !drawBoardSprite(c, B)) drawCapture(c, B.s, active);
      withStickerRot(c, () => drawCaption(c, B.s));
    });
  for (const c of boardStickers()) if (c !== activeCap) one(c, false);
  if (activeCap) one(activeCap, true);
  drawingContext.restore(); // 자르기 끝

  drawBoardDate(); // 날짜는 스티커보다 항상 위

  drawBoardHands(B);

  if (boardStickers().length === 0) {
    noStroke();
    fill(160);
    textFont("sans-serif");
    textSize(16);
    textAlign(CENTER, CENTER);
    text("오늘 만든 스티커가 없어요", width / 2, height / 2);
  }

  drawMenu();

  if (flash > 0) {
    noStroke();
    fill(255, flash);
    rect(0, 0, width, height);
    flash -= 20;
  }
}

// ── 스티커 찾기 (화면 좌표 X, Y) ────────────
// 위에 있는 것부터 검사
function stickerAt(X, Y, onlyMine = false) {
  const B = boardView();
  const order = boardStickers().filter(
    (c) => c !== activeCap && (!onlyMine || canEdit(c)),
  );
  if (activeCap) order.push(activeCap);
  for (let i = order.length - 1; i >= 0; i--) {
    const c = order[i];
    // 화면 좌표 → 이 스티커 기준 카메라 좌표 (스티커는 위치만 옮겨지고 크기는 B.s배)
    const px = c.cx + (X - B.x(c.cx)) / B.s,
      py = c.cy + (Y - B.y(c.cy)) / B.s;
    // 스티커 각도만큼 되돌린 좌표에서 검사
    let qx = px,
      qy = py;
    if (c.rot) {
      const cs = Math.cos(-c.rot),
        sn = Math.sin(-c.rot);
      const dx = px - c.cx,
        dy = py - c.cy;
      qx = c.cx + dx * cs - dy * sn;
      qy = c.cy + dx * sn + dy * cs;
    }
    // 보드 위 좌표 → 원래 오려낸 모양 기준 좌표로 되돌리기
    const lx = (qx - c.cx) / c.sc + (c.x + c.w / 2);
    const ly = (qy - c.cy) / c.sc + (c.y + c.h / 2);
    const inside = polysOf(c).some((poly) => pointInPolygon(lx, ly, poly));
    const inHole = (c.holes || []).some((poly) => pointInPolygon(lx, ly, poly));
    if (inside && !inHole) return c;
    // 붙어 있는 텍스트 박스도 같은 스티커 (클릭·꼬집기 모두)
    const cap = captionRect(c, B.s);
    if (
      cap &&
      qx >= cap.x &&
      qx <= cap.x + cap.w &&
      qy >= cap.y &&
      qy <= cap.y + cap.h
    )
      return c;
  }
  return null;
}

// 스티커의 외곽선 목록 (예전 스티커는 외곽선 하나)
function polysOf(c) {
  return c.polys && c.polys.length ? c.polys : [c.pts];
}

// 테두리를 그릴 선 전체 (바깥 외곽선 + 뚫린 곳 외곽선)
function outlinesOf(c) {
  return polysOf(c).concat(c.holes || []);
}

function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i],
      b = pts[j];
    if (
      a.y > y !== b.y > y &&
      x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

// 화면(마우스) 좌표 → 카메라 좌표
function screenToCam(mx, my) {
  const v = viewTransform();
  return { x: (mx - v.ox) / v.s, y: (my - v.oy) / v.s };
}

function bringToFront(c) {
  captures = captures.filter((x) => x !== c);
  captures.push(c);
  c.z = Date.now();
}

// ── 마우스 메뉴: [텍스트] [삭제] ─────────────
const MENU_COUNT = 2;

function menuItems(cap) {
  return ["텍스트", "삭제"];
}

function menuItemRects() {
  // 항상 [텍스트] [녹음 / 녹음 삭제] [삭제] 자리 고정
  return menu.items.map((label, i) => ({
    label,
    x: menu.x + i * (MENU.w + 6),
    y: menu.y,
    w: MENU.w,
    h: MENU.h,
  }));
}

function menuItemAt(mx, my) {
  if (!menu) return null;
  for (const r of menuItemRects()) {
    if (mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h)
      return r.label;
  }
  return null;
}

function overMenuBtn() {
  return !!menuItemAt(mouseX, mouseY);
}

function drawMenu() {
  if (!menu) return;
  const col = menu.cap.col;
  for (const r of menuItemRects()) {
    const hover = menuItemAt(mouseX, mouseY) === r.label;
    noStroke();
    fill(0, 40);
    rect(r.x + 3, r.y + 4, r.w, r.h, 8); // 그림자
    stroke(col);
    strokeWeight(2);
    fill(hover ? color(col) : 255);
    rect(r.x, r.y, r.w, r.h, 8);
    noStroke();
    fill(hover ? textColorFor(col) : 0);
    textFont("sans-serif");
    textStyle(NORMAL);
    textSize(15);
    textAlign(CENTER, CENTER);
    text(r.label, r.x + r.w / 2, r.y + r.h / 2);
  }
}

// ── 텍스트 입력창 ────────────────────────────
let textInput = null;

function openTextInput(cap, x, y) {
  closeTextInput();
  const inp = createInput(cap.text || "");
  inp.attribute("placeholder", "텍스트 입력 후 Enter (Esc 취소)");
  inp.position(constrain(x, 8, width - 340), constrain(y, 8, height - 52));
  inp.size(320, 40);
  inp.style("font-size", "16px");
  inp.style("padding", "0 12px");
  inp.style("border", "3px solid " + cap.col);
  inp.style("border-radius", "8px");
  inp.style("outline", "none");
  inp.style("box-sizing", "border-box");
  inp.elt.addEventListener("keydown", (e) => {
    e.stopPropagation(); // 입력 중에는 단축키(S, C, D, B…)가 동작하지 않게
    if (e.isComposing) return; // 한글 조합 중 Enter는 무시
    if (e.key === "Enter") {
      setCaptureText(cap, inp.value());
      closeTextInput();
    } else if (e.key === "Escape") {
      closeTextInput();
    }
  });
  inp.elt.addEventListener("blur", () => setTimeout(closeTextInput, 0));
  textInput = inp;
  setTimeout(() => inp.elt.focus(), 30);
}

function closeTextInput() {
  if (!textInput) return;
  const t = textInput;
  textInput = null;
  t.remove();
}

function setCaptureText(cap, value) {
  const t = value.trim();
  cap.text = t;
  if (t && !cap.label) cap.label = randomLabelSpot(cap);
  if (!t) cap.label = null;
  saveCapture(cap);
}

// ── 텍스트 라벨 ──────────────────────────────
const LABEL_SIZE = 18; // 글자 크기 (화면 px, 사진 크기와 무관)
const LABEL_LEADING = 30; // 행간
const LABEL_WRAP = 20; // 한 줄 최대 글자 수 (공백 포함)
const LABEL_PAD_X = 10;
const LABEL_PAD_Y = 2;
const DARK_TEXT_COLORS = ["#78FF4E", "#FBF259"]; // 이 색 박스는 검은 글씨

function textColorFor(col) {
  return DARK_TEXT_COLORS.includes(col) ? 0 : 255;
}

// 단어 단위 줄바꿈: 한 줄이 공백 포함 LABEL_WRAP자를 넘지 않게
// (한 단어가 LABEL_WRAP자보다 길면 그 단어만 글자 단위로 자름)
function wrapText(t) {
  const lines = [];
  let line = "";
  const len = (x) => Array.from(x).length;
  for (let word of t.split(/\s+/).filter(Boolean)) {
    while (len(word) > LABEL_WRAP) {
      if (line) {
        lines.push(line);
        line = "";
      }
      const chars = Array.from(word);
      lines.push(chars.slice(0, LABEL_WRAP).join(""));
      word = chars.slice(LABEL_WRAP).join("");
    }
    if (!line) line = word;
    else if (len(line) + 1 + len(word) <= LABEL_WRAP) line += " " + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// 테두리 위의 아무 지점 하나 + 박스를 어느 쪽으로 얼마나 밀지 랜덤으로 정함
function randomLabelSpot(c) {
  // 외곽선이 여러 개면 둘레 길이에 비례해서 하나를 고름
  const polys = polysOf(c);
  const perim = polys.map((pts) =>
    pts.reduce((sum, p, i) => {
      const q = pts[(i + 1) % pts.length];
      return sum + dist(p.x, p.y, q.x, q.y);
    }, 0),
  );
  let pr = random(perim.reduce((a, b) => a + b, 0));
  let pi = 0;
  while (pi < polys.length - 1 && pr > perim[pi]) pr -= perim[pi++];

  const pts = polys[pi];
  let total = 0;
  const lens = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const l = dist(p.x, p.y, q.x, q.y);
    total += l;
    return l;
  });
  let r = random(total);
  let edge = 0;
  while (edge < lens.length - 1 && r > lens[edge]) r -= lens[edge++];
  return {
    poly: pi, // 몇 번째 외곽선인지
    edge,
    t: lens[edge] ? r / lens[edge] : 0, // 변 위의 위치 (0~1)
    u: random(0.15, 0.85), // 박스가 그 지점을 기준으로 얼마나 밀려 있는지
  };
}

// 라벨이 붙는 지점(카메라 좌표)과 바깥쪽 방향
function labelAnchor(c) {
  const polys = polysOf(c);
  const pts = polys[min(c.label.poly || 0, polys.length - 1)];
  const a = pts[c.label.edge % pts.length];
  const b = pts[(c.label.edge + 1) % pts.length];
  const lx = lerp(a.x, b.x, c.label.t);
  const ly = lerp(a.y, b.y, c.label.t);

  // 다각형이 도는 방향에 맞춰 바깥쪽 법선 구하기
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i],
      q = pts[(i + 1) % pts.length];
    area += p.x * q.y - q.x * p.y;
  }
  let nx = b.y - a.y;
  let ny = -(b.x - a.x);
  if (area < 0) {
    nx = -nx;
    ny = -ny;
  }

  // 원래 모양 좌표 → 보드 위 좌표
  return {
    x: (lx - (c.x + c.w / 2)) * c.sc + c.cx,
    y: (ly - (c.y + c.h / 2)) * c.sc + c.cy,
    nx,
    ny,
  };
}

// 자막 스타일 박스 (카메라 좌표 안에서 그리되 크기는 화면 px 고정)
// 자막 박스 크기 계산 (s = 현재 확대 배율, 화면 기준이면 1)
function measureCaption(t, s) {
  const lines = wrapText(t);
  textFont("Pretendard"); // index.html에서 불러온 웹폰트
  textStyle(BOLD);
  textSize(LABEL_SIZE / s);
  textLeading(LABEL_LEADING / s);
  let tw = 0;
  for (const l of lines) tw = max(tw, textWidth(l));
  return {
    lines,
    w: tw + (LABEL_PAD_X * 2) / s,
    h: (lines.length * LABEL_LEADING + LABEL_PAD_Y * 2) / s,
  };
}

function drawCaptionBox(m, col, bx, by, s) {
  noStroke();
  fill(col);
  rect(bx, by, m.w, m.h);
  fill(textColorFor(col));
  textAlign(LEFT, CENTER); // 왼끝맞춤
  for (let i = 0; i < m.lines.length; i++) {
    text(
      m.lines[i],
      bx + LABEL_PAD_X / s,
      by + (LABEL_PAD_Y + LABEL_LEADING * (i + 0.5)) / s,
    );
  }
  textStyle(NORMAL);
  // 화면을 흐르는 빛 (글자 위까지 박스 전체에)
  const ctx = drawingContext;
  shineInPath(
    ctx,
    () => {
      ctx.beginPath();
      ctx.rect(bx, by, m.w, m.h);
    },
    shineProgress(),
    { x: bx, y: by, w: m.w, h: m.h },
  );
}

// 보드 위 텍스트 박스 위치·크기 (카메라 좌표)
function captionRect(c, s) {
  if (!c.text || !c.label) return null;
  const m = measureCaption(c.text, s);
  const bw = m.w;
  const bh = m.h;

  const an = labelAnchor(c);
  const u = c.label.u;
  let bx, by;
  if (abs(an.ny) >= abs(an.nx)) {
    // 위나 아래에 붙음
    bx = an.x - u * bw;
    by = an.ny < 0 ? an.y - bh : an.y;
  } else {
    // 옆에 붙음
    by = an.y - u * bh;
    bx = an.nx < 0 ? an.x - bw : an.x;
  }

  return { x: bx, y: by, w: bw, h: bh, m };
}

// 텍스트 박스 그림자: 스티커 그림자와 같은 값 (스티커보다 먼저 그려서 한 덩어리처럼)
function drawCaptionShadow(c, s, lifted) {
  const r = captionRect(c, s);
  if (!r) return;
  const ctx = drawingContext;
  const dpr = pixelDensity();
  const path = () => {
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
  };
  if (lifted)
    stickerShadow(ctx, path, c.col, 30 * dpr, 12 * dpr, 18 * dpr, 0.32, 0.01);
  else
    stickerShadow(
      ctx,
      path,
      c.col,
      SHADOW_BLUR * dpr,
      SHADOW_OFFSET.x * dpr,
      SHADOW_OFFSET.y * dpr,
      STICKER_SHADOW,
      0.01,
    );
}

// 스티커 각도만큼 돌린 상태에서 fn 실행 (텍스트 박스도 스티커와 같이 돌아감)
function withStickerRot(c, fn) {
  if (!c.rot) return fn();
  push();
  translate(c.cx, c.cy);
  rotate(c.rot);
  translate(-c.cx, -c.cy);
  fn();
  pop();
}

function drawCaption(c, s) {
  const r = captionRect(c, s);
  if (r) drawCaptionBox(r.m, c.col, r.x, r.y, s);
}

function deleteCapture(c) {
  captures = captures.filter((x) => x !== c);
  if (activeCap === c) {
    activeCap = null;
    grabbing = false;
  }
  deleteStored(c);
  showHint("삭제했어요");
}

// 캡처 하나 그리기: 원래 오려낸 모양 → (cx, cy)로 옮기고 sc배
function drawCapture(c, s, active) {
  push();
  translate(c.cx, c.cy);
  rotate(c.rot || 0); // 왼손으로 정한 각도
  scale(c.sc);
  translate(-(c.x + c.w / 2), -(c.y + c.h / 2));
  // 그림자: 손으로 들고 옮기는 중이면 보드에서 떠 있는 것처럼 크고 흐리게
  {
    const ctx = drawingContext;
    const dpr = pixelDensity();
    const lifted = active && grabbing;
    const path = () => {
      ctx.beginPath();
      for (const poly of outlinesOf(c)) {
        poly.forEach((p, k) =>
          k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y),
        );
        ctx.closePath();
      }
    };
    const bw = (BORDER_WEIGHT * 2) / (s * c.sc);
    if (lifted)
      stickerShadow(ctx, path, c.col, 30 * dpr, 12 * dpr, 18 * dpr, 0.32, bw);
    else
      stickerShadow(
        ctx,
        path,
        c.col,
        SHADOW_BLUR * dpr,
        SHADOW_OFFSET.x * dpr,
        SHADOW_OFFSET.y * dpr,
        STICKER_SHADOW,
        bw,
      );
  }
  // 테두리를 두 배 두께로 먼저 그리고 그 위에 사진을 덮음
  // → 사진 안쪽 절반은 가려지고 바깥쪽 절반만 보임 (테두리가 사진을 파고들지 않음)
  noFill();
  stroke(c.col);
  strokeWeight((BORDER_WEIGHT * 2) / (s * c.sc));
  strokeJoin(ROUND);
  if (active && !grabbing) {
    // 아직 배치 전: 테두리를 점선으로
    drawingContext.setLineDash([16 / (s * c.sc), 10 / (s * c.sc)]);
  }
  for (const poly of outlinesOf(c)) {
    beginShape();
    for (const p of poly) vertex(p.x, p.y);
    endShape(CLOSE);
  }
  drawingContext.setLineDash([]);
  image(c.img, c.x, c.y, c.w, c.h);
  // 몇 초마다 빛 반사
  const p = shineProgress();
  if (p !== null && !active) drawShine(drawingContext, c, p);
  pop();
}

// ─────────────────────────────────────────────
// 그림자 + 빛 반사
//   그림자: 테두리까지 포함한 스티커 모양보다 크게 퍼지게 → 스티커끼리 겹쳐도 구분됨
//   빛 반사: 몇 초마다 화면 전체를 비스듬한 빛줄기가 천천히 쓸고 지나감
//            스티커들이 그 빛을 받아 지나가는 순서대로 은은하게 반짝임
// ─────────────────────────────────────────────
const STICKER_SHADOW = 0.45; // 그림자 진하기
const SHADOW_BLUR = 6; // 그림자 퍼짐 (화면 px, 작을수록 또렷)
const SHADOW_OFFSET = { x: 2, y: 3 }; // 그림자 위치 (빛이 왼쪽 위에서 온다고 보고 오른쪽 아래로)
const SHINE_EVERY = 9; // 빛이 화면을 한 번 지나가는 간격 (초)
const SHINE_TIME = 4; // 화면 끝에서 끝까지 지나가는 데 걸리는 시간 (초, 클수록 느림)
const SHINE_STRENGTH = 0.22; // 빛 밝기
const SHINE_WIDTH = 260; // 빛줄기 폭 (화면 px)
const SHINE_ANGLE = 0.55; // 빛줄기 기울기 (0 = 세로 줄, 클수록 눕힘)

// 스티커 모양대로 그림자만 그림
//   모양을 그 자리에 칠하되(나중에 테두리·사진이 덮음) 그림자 효과만 남김
//   테두리 두께까지 포함해서 칠해야 그림자가 테두리 밖으로 보임
function stickerShadow(ctx, pathFn, col, blur, ox, oy, alpha, lineW) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0," + alpha.toFixed(3) + ")";
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = ox;
  ctx.shadowOffsetY = oy;
  pathFn();
  ctx.fillStyle = col;
  ctx.fill("evenodd");
  ctx.strokeStyle = col;
  ctx.lineWidth = lineW;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

// 화면 요소(버튼·로고·사람 칸)용 그림자 — 스티커와 같은 그림자
function uiShadow(ctx, pathFn, col, lineW) {
  const dpr = pixelDensity();
  stickerShadow(
    ctx,
    pathFn,
    col,
    SHADOW_BLUR * dpr,
    SHADOW_OFFSET.x * dpr,
    SHADOW_OFFSET.y * dpr,
    STICKER_SHADOW,
    lineW,
  );
}

// 화면 전체를 지나가는 빛의 위치 (0~1, 지나가는 중이 아니면 null)
//   모든 스티커가 같은 빛을 받아서, 빛이 화면을 따라 흘러가며 차례로 반짝임
function shineProgress() {
  const t = (millis() / 1000) % SHINE_EVERY;
  return t < SHINE_TIME ? t / SHINE_TIME : null;
}

// 화면 기준 비스듬한 빛줄기를 이 스티커 모양 안에만 비춤
function drawShine(ctx, c, p) {
  const pad = BORDER_WEIGHT * 4;
  shineInPath(
    ctx,
    () => {
      ctx.beginPath();
      for (const poly of outlinesOf(c)) {
        poly.forEach((q, i) =>
          i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y),
        );
        ctx.closePath();
      }
    },
    p,
    { x: c.x - pad, y: c.y - pad, w: c.w + pad * 2, h: c.h + pad * 2 },
  );
}

// 아무 모양(pathFn이 만드는 경로) 안에만 화면 전체를 흐르는 빛을 비춤
//   스티커, 로고, 버튼, 사람 고르기 칸 모두 같은 빛줄기를 받음
// box: 모양이 들어 있는 사각형 (지금 좌표계 기준) — 주면 빛이 안 닿을 땐 아예 건너뛰고,
//      닿을 땐 그 사각형만 칠해서 훨씬 가벼움
function shineInPath(ctx, pathFn, p, box) {
  if (p === null || p === undefined) return;
  // 빛 방향 (왼쪽 위 → 오른쪽 아래로 흐름)
  const dx = 1,
    dy = SHINE_ANGLE;
  const dl = Math.hypot(dx, dy);
  const ux = dx / dl,
    uy = dy / dl;
  const span = width * ux + height * uy; // 화면을 가로지르는 길이
  const center = -SHINE_WIDTH + p * (span + SHINE_WIDTH * 2);
  // 처음과 끝은 약하게
  const a = SHINE_STRENGTH * Math.sin(Math.PI * p);

  const dpr = pixelDensity();
  let fx = 0,
    fy = 0,
    fw = width,
    fh = height;
  if (box) {
    // 사각형 네 모서리를 화면 좌표로
    const t = ctx.getTransform();
    let x0 = 1e9,
      y0 = 1e9,
      x1 = -1e9,
      y1 = -1e9,
      p0 = 1e9,
      p1 = -1e9;
    for (const [bx, by] of [
      [box.x, box.y],
      [box.x + box.w, box.y],
      [box.x, box.y + box.h],
      [box.x + box.w, box.y + box.h],
    ]) {
      const X = (t.a * bx + t.c * by + t.e) / dpr,
        Y = (t.b * bx + t.d * by + t.f) / dpr;
      x0 = Math.min(x0, X);
      x1 = Math.max(x1, X);
      y0 = Math.min(y0, Y);
      y1 = Math.max(y1, Y);
      const pr = X * ux + Y * uy; // 빛 방향으로 잰 위치
      p0 = Math.min(p0, pr);
      p1 = Math.max(p1, pr);
    }
    if (p1 < center - SHINE_WIDTH / 2 || p0 > center + SHINE_WIDTH / 2) return; // 빛줄기가 안 닿음
    fx = x0;
    fy = y0;
    fw = x1 - x0;
    fh = y1 - y0;
  }

  ctx.save();
  // 모양대로 자르기 (지금 좌표계 기준)
  pathFn();
  ctx.clip("evenodd");
  // 빛은 화면 좌표로 그림 → 모든 스티커에 같은 빛줄기가 이어져 보임
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const g = ctx.createLinearGradient(
    ux * (center - SHINE_WIDTH / 2),
    uy * (center - SHINE_WIDTH / 2),
    ux * (center + SHINE_WIDTH / 2),
    uy * (center + SHINE_WIDTH / 2),
  );
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.42, "rgba(255,255,255," + (a * 0.7).toFixed(3) + ")");
  g.addColorStop(0.5, "rgba(255,255,255," + a.toFixed(3) + ")");
  g.addColorStop(0.58, "rgba(255,255,255," + (a * 0.7).toFixed(3) + ")");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = g;
  ctx.fillRect(fx, fy, fw, fh);
  ctx.restore();
}

// ─────────────────────────────────────────────
// 보드 배경: 깨끗한 흰 종이 한 장 + 부드러운 그림자
//   왼쪽·아래로 밑에 깔린 종이 몇 장이 살짝 비어져 나온 모양
//   창 크기가 바뀌면 같이 바뀜 (매 프레임 창 크기로 계산)
// ─────────────────────────────────────────────
const PAPER_SIDE = 0.016; // 좌우 바깥 여백 (창 너비 비율)
const PAPER_TOP = 40; // 종이 위 여백 (버튼 줄 아래부터, px)
const PAPER_BOTTOM = 52; // 종이 아래 여백 (px)
const PAPER_DATE_SIZE = 15; // 종이 오른쪽 아래 날짜 글자 크기
const PAPER_DATE_H = 32; // 날짜 검정 띠 높이
const PAPER_DATE_MARGIN = 18; // 종이 아래 끝에서 날짜까지 거리
const PAPER_SHADOW_SCALE = 2; // 종이 그림자 크기 (스티커 그림자의 몇 배, 방향·진하기는 스티커와 같음)

// 맨 위 종이 사각형 (밑장들은 여기서 오른쪽·아래로 비어져 나옴)
function bookRect() {
  const x = width * PAPER_SIDE;
  const y = BTN.margin + BTN.h + PAPER_TOP;
  return { x, y, w: width - x * 2, h: height - y - PAPER_BOTTOM };
}

function drawBookBackground() {
  const b = bookRect();
  drawPaper(b.x, b.y, b.w, b.h);
}

// 흰 종이 한 장 + 바깥에만 드리우는 그림자 (보드 종이, 콜렉트북 칸 종이 공용)
//   스티커와 같은 진하기·방향(오른쪽 아래), 크기만 PAPER_SHADOW_SCALE배
function drawPaper(x, y, w, h) {
  const sp = paperSprite(w, h);
  drawingContext.drawImage(sp.cv, x - sp.m, y - sp.m, sp.W, sp.H);
}

// 종이 + 그림자를 크기별로 한 번만 그려 둠 (매 프레임 흐림 그림자를 다시 계산하지 않게)
const paperCache = new Map();
function paperSprite(w, h) {
  const dpr = pixelDensity();
  const key = w.toFixed(1) + "|" + h.toFixed(1) + "|" + dpr;
  let sp = paperCache.get(key);
  if (sp) return sp;
  const k = PAPER_SHADOW_SCALE;
  const m = ceil(
    SHADOW_BLUR * k * 2 + max(SHADOW_OFFSET.x, SHADOW_OFFSET.y) * k + 4,
  );
  const W = w + m * 2,
    H = h + m * 2;
  const cv = document.createElement("canvas");
  cv.width = ceil(W * dpr);
  cv.height = ceil(H * dpr);
  const ctx = cv.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.rect(m, m, w, h);
  ctx.clip("evenodd"); // 종이 안쪽엔 그림자가 안 들어가게 잘라냄
  ctx.shadowColor = "rgba(0,0,0," + STICKER_SHADOW + ")";
  ctx.shadowBlur = SHADOW_BLUR * k * dpr;
  ctx.shadowOffsetX = SHADOW_OFFSET.x * k * dpr;
  ctx.shadowOffsetY = SHADOW_OFFSET.y * k * dpr;
  ctx.fillStyle = "#000";
  ctx.fillRect(m, m, w, h);
  ctx.restore();
  ctx.fillStyle = "#fff";
  ctx.fillRect(m, m, w, h);
  sp = { cv, m, W, H };
  if (paperCache.size > 20) freeCanvases(paperCache);
  paperCache.set(key, sp);
  return sp;
}

// 종이 아래 가운데: 오늘 날짜 (검정 직사각형 + 흰 글씨 + 스티커와 같은 그림자)
//   스티커를 다 그린 뒤에 그려서, 사진이 겹쳐도 날짜가 항상 위에 보임
function drawBoardDate() {
  const b = bookRect();
  drawDateBox(
    koreanDate(todayKey()),
    b.x + b.w / 2,
    b.y + b.h - PAPER_DATE_MARGIN,
    PAPER_DATE_SIZE,
    PAPER_DATE_H,
    false,
  ); // 그림자 없음
}

// 검정 직사각형 + 흰 글씨 날짜 (가운데 cx, 아래 끝 bottom 기준) + 스티커와 같은 그림자
//   스티커가 아니라 종이에 적힌 표시라서 끌기·클릭·빛 효과 대상이 아님
// 날짜: 바탕 없이 검은 글씨만 (가운데 cx, 아래 끝 bottom 기준 — 상자를 쓰던 자리와 같은 위치)
function drawDateText(label, cx, bottom, size, h) {
  const ctx = drawingContext;
  ctx.save();
  ctx.font = "700 " + size + "px Pretendard";
  ctx.fillStyle = "#000";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, cx, bottom - h / 2 + 1);
  ctx.restore();
}

function drawDateBox(label, cx, bottom, size, h, shadow = true) {
  const ctx = drawingContext;
  ctx.save();
  ctx.font = "700 " + size + "px Pretendard";
  const padX = size * 0.8;
  const tw = ctx.measureText(label).width + padX * 2,
    th = h;
  const tx = cx - tw / 2,
    ty = bottom - th;
  if (shadow)
    uiShadow(
      ctx,
      () => {
        ctx.beginPath();
        ctx.rect(tx, ty, tw, th);
      },
      "#000",
      0.01,
    );
  ctx.fillStyle = "#000";
  ctx.fillRect(tx, ty, tw, th);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(label, tx + tw / 2, glyphBaseline(ctx, label, ty, th));
  ctx.restore();
}

// 실제 글자 모양(위끝~아래끝)이 상자 높이 가운데 오도록 하는 기준선 → 위아래 여백이 똑같음
function glyphBaseline(ctx, label, top, h) {
  const m = ctx.measureText(label);
  const asc = m.actualBoundingBoxAscent,
    desc = m.actualBoundingBoxDescent;
  return top + (h - (asc + desc)) / 2 + asc;
}

// "2026-12-01" → "12월 1일"
function monthDayLabel(key) {
  const [, m, d] = key.split("-");
  return parseInt(m, 10) + "월 " + parseInt(d, 10) + "일";
}

// 손 표시 색 = 지금 들어와 있는 사람의 색
function currentColor() {
  return me ? userColor(me) : "#999999";
}

// 보드 위 손 표시 — 들어와 있는 사람 색
function drawBoardHands(B) {
  const col = currentColor();
  textFont("sans-serif");

  // 왼손: 엄지·검지 두 점 + 사이 선 = 크기 조절 (화면 좌표로 옮겨서 그림)
  const L = handState.Left;
  if (L.info) {
    const f = L.info;
    const tx = B.x(f.tx),
      ty = B.y(f.ty),
      ix = B.x(f.ix),
      iy = B.y(f.iy);
    stroke(col);
    strokeWeight(3);
    line(tx, ty, ix, iy);
    noFill();
    strokeWeight(4);
    circle(tx, ty, 22);
    circle(ix, iy, 22);
    noStroke();
    fill(col);
    textSize(13);
    textAlign(CENTER, BOTTOM);
    const label = activeCap
      ? "L  " +
        round(activeCap.sc * 100) +
        "% · " +
        round(degrees(activeCap.rot || 0)) +
        "°"
      : "L";
    text(label, (tx + ix) / 2, min(ty, iy) - 16);
  }

  // 오른손: 꼬집으면 꽉 찬 원, 아니면 테두리 원
  const R = handState.Right;
  if (R.pen) {
    const px = B.x(R.pen.x),
      py = B.y(R.pen.y);
    strokeWeight(4);
    stroke(col);
    if (R.pinched) fill(col);
    else noFill();
    circle(px, py, R.pinched ? 26 : 34);
    noStroke();
    fill(col);
    textSize(13);
    textAlign(CENTER, BOTTOM);
    text("R", px, py - 24);
  }
}

// ─────────────────────────────────────────────
// 캡처
// ─────────────────────────────────────────────
// 외곽선(거울 좌표) 모양대로 src(뒤집기 전 원래 프레임)를 오려 스티커로 만듦
// input = 외곽선 하나 [{x,y}…] 또는 여러 개 [[{x,y}…], […]]
function captureLasso(input, src) {
  const polys = Array.isArray(input[0]) ? input : [input];
  const holes = input.holes || [];
  const pts = [].concat(...polys); // 크기 계산용
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of pts) {
    minX = min(minX, p.x);
    minY = min(minY, p.y);
    maxX = max(maxX, p.x);
    maxY = max(maxY, p.y);
  }
  minX = floor(constrain(minX, 0, CAM_W));
  minY = floor(constrain(minY, 0, CAM_H));
  maxX = ceil(constrain(maxX, 0, CAM_W));
  maxY = ceil(constrain(maxY, 0, CAM_H));
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 10 || h < 10) return;

  const pg = createGraphics(w, h);
  pg.pixelDensity(1);
  const ctx = pg.drawingContext;

  ctx.save();
  ctx.beginPath();
  for (const poly of polys.concat(holes)) {
    ctx.moveTo(poly[0].x - minX, poly[0].y - minY);
    for (const p of poly) ctx.lineTo(p.x - minX, p.y - minY);
    ctx.closePath();
  }
  ctx.clip("evenodd"); // 뚫린 곳(holes)은 빼고 오림

  pg.push();
  pg.translate(-minX, -minY);
  pg.translate(CAM_W, 0);
  pg.scale(-1, 1);
  if (src) ctx.drawImage(src, 0, 0, CAM_W, CAM_H);
  else pg.image(video, 0, 0, CAM_W, CAM_H);
  pg.pop();
  ctx.restore();

  const img = pg.get();
  pg.remove();

  // 이전 캡처를 아직 안 붙였으면 그 자리에 붙임
  if (activeCap) placeActive();

  const now = new Date();
  const cap = {
    id: now.getTime(),
    createdAt: now.toISOString(), // 만든 시각 (UTC, 표준 형식)
    createdLocal: formatLocal(now), // 만든 시각 (내 컴퓨터 시간, 읽기 쉬운 형식)
    img,
    data: img.canvas.toDataURL("image/png"),
    x: minX,
    y: minY,
    w,
    h,
    pts: polys[0].map((p) => ({ x: p.x, y: p.y })),
    polys: polys.map((poly) => poly.map((p) => ({ x: p.x, y: p.y }))),
    holes: holes.map((poly) => poly.map((p) => ({ x: p.x, y: p.y }))),
    owner: me,
    col: userColor(me), // 사람마다 정해진 색
    cx: minX + w / 2,
    cy: minY + h / 2,
    sc: 1,
    z: Date.now(),
    placed: false,
  };
  captures.push(cap);
  activeCap = cap;
  grabbing = false;
  saveCapture(cap);

  mode = "board"; // 캡처하면 바로 보드로
  flash = 160;
  showHint(
    "왼손 벌리기로 크기 · 기울이기로 각도 · 오른손 꼬집어서 옮기기",
    HAND_HINT_MS,
  );
  if (AUTO_SAVE) img.save("lasso_" + Date.now(), "png");
}

const HAND_HINT_MS = 7000; // 스티커 만든 뒤 손 조작 안내가 떠 있는 시간 (ms)

function showHint(t, ms = HINT_MS) {
  hint = t;
  hintTime = millis();
  hintDur = ms; // 이 안내가 떠 있는 시간
}

function viewTransform() {
  const s = max(width / CAM_W, height / CAM_H);
  return { s, ox: (width - CAM_W * s) / 2, oy: (height - CAM_H * s) / 2 };
}

// ─────────────────────────────────────────────
// 보드 버튼 / UI
// ─────────────────────────────────────────────
// ── 오른쪽 위 버튼: 로고처럼 글자 모양을 따라 투박하게 오려낸 바탕
const BTN_TEXT = 16; // 글자 크기
const BTN_PAD = 0.55; // 바탕이 글자 밖으로 나오는 정도
const BTN_ROUGH = 0.12; // 윤곽선 투박함
const BTN_STROKE = 4; // 윤곽선 두께

function buttonLabel(b) {
  return b.label; // 개수는 표시하지 않음
}

function buttonRects() {
  // 오른쪽부터 콜렉트북, 그 왼쪽에 보드 (글자 길이에 맞춰 크기가 정해짐)
  const out = [];
  let x = width - BTN.margin;
  const cy = BTN.margin + BTN.h / 2;
  for (let i = BUTTONS.length - 1; i >= 0; i--) {
    const b = BUTTONS[i];
    const label = buttonLabel(b);
    const sh = roughShape(label, BTN_TEXT, 700, BTN_PAD, BTN_ROUGH);
    x -= sh.w;
    out.unshift({ ...b, label, sh, x, y: cy - sh.h / 2, w: sh.w, h: sh.h });
    x -= BTN.gap + BTN_STROKE;
  }
  return out;
}

// 왼쪽 위 "설정" 버튼 — 보드·콜렉트북과 같은 높이·여백·모양
function settingsRect() {
  const label = "설정";
  const sh = roughShape(label, BTN_TEXT, 700, BTN_PAD, BTN_ROUGH);
  const cy = BTN.margin + BTN.h / 2;
  return {
    key: "settings",
    label,
    sh,
    x: BTN.margin,
    y: cy - sh.h / 2,
    w: sh.w,
    h: sh.h,
  };
}

// 왼쪽 위 버튼 오른쪽 끝 (그 옆에 오는 것들 시작 위치)
function settingsRight() {
  const r = settingsRect();
  return r.x + r.w + BTN_STROKE;
}

function allButtonRects() {
  return [settingsRect()].concat(buttonRects(), [finderBtnRect()]);
}

function buttonAt(mx, my) {
  if (mode === "pick") return null;
  for (const b of allButtonRects()) {
    if (mx > b.x && mx < b.x + b.w && my > b.y && my < b.y + b.h) return b.key;
  }
  return null;
}

function overButton() {
  return !!buttonAt(mouseX, mouseY);
}

function drawButtons() {
  if (mode === "pick") {
    cursor(pickerAt(mouseX, mouseY) ? HAND : ARROW);
    return;
  }
  const hoverKey = buttonAt(mouseX, mouseY);

  // 마우스 커서 모양
  let pointer = !!hoverKey;
  if (finderOpen) {
    // 찾아보기 중엔 버튼 위에서만 손 모양 (뒤 화면은 무시)
  } else {
    if (!pointer && mode === "board") {
      pointer = overMenuBtn() || !!stickerAt(mouseX, mouseY, true);
    }
    if (!pointer && mode === "book" && !detail)
      pointer = bookIndexAt(mouseX, mouseY) >= 0 || !!bookTabAt(mouseX, mouseY);
    if (!pointer && mode === "book" && detail)
      pointer = overRect(detailDeleteRect);
    if (!pointer && mode === "settings")
      pointer = !!settingsButtonAt(mouseX, mouseY);
  }
  cursor(pointer ? HAND : ARROW);

  // 색 정하기
  //   홈(스티커 만드는 화면): 내 색 윤곽선 + 흰 바탕 (내 색이 연하면 검은 바탕)
  //   보드·콜렉트북: 검은 윤곽선 + 흰 바탕
  //   마우스를 올리거나 누르면: 홈은 내 색, 보드·콜렉트북은 검정으로 채움
  const uc = userColor(me);
  const lightUser = DARK_TEXT_COLORS.includes(uc);
  for (const b of allButtonRects()) {
    const hover = hoverKey === b.key;
    let line, bg, fg;
    if (mode === "home") {
      line = uc;
      bg = lightUser ? "#000" : "#fff";
      fg = lightUser ? "#fff" : "#000";
    } else {
      line = "#000";
      bg = "#fff";
      fg = "#000";
    }
    if (mode === b.key) {
      // 지금 들어와 있는 화면의 버튼: 검은 바탕 + 흰 글씨 (누른 상태처럼)
      line = "#000";
      bg = "#000";
      fg = "#fff";
    } else if (hover) {
      if (mode === "home") {
        // 홈: 내 색 윤곽선 + 내 색으로 채움
        line = uc;
        bg = uc;
        fg = lightUser ? "#000" : "#fff";
      } else {
        // 보드·콜렉트북: 검정으로 채움
        line = "#000";
        bg = "#000";
        fg = "#fff";
      }
    }

    const ctx = drawingContext;
    const btnPath = () => {
      ctx.beginPath();
      b.sh.pts.forEach((p, i) =>
        i ? ctx.lineTo(b.x + p.x, b.y + p.y) : ctx.moveTo(b.x + p.x, b.y + p.y),
      );
      ctx.closePath();
    };
    uiShadow(ctx, btnPath, bg, BTN_STROKE);
    btnPath();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineJoin = "round";
    ctx.lineWidth = BTN_STROKE;
    ctx.strokeStyle = line;
    ctx.stroke();

    noStroke();
    fill(fg);
    textFont("Pretendard");
    textStyle(BOLD);
    textSize(BTN_TEXT);
    textAlign(LEFT, BASELINE);
    text(b.label, b.x + b.sh.textX, b.y + b.sh.baseY);
    textStyle(NORMAL);
    shineInPath(ctx, btnPath, shineProgress(), {
      x: b.x - 4,
      y: b.y - 4,
      w: b.w + 8,
      h: b.h + 8,
    }); // 화면을 흐르는 빛
  }
}

// 같은 버튼을 다시 누르면 홈으로
function setMode(target) {
  mode = mode === target && target !== "pick" ? "home" : target;
  updateHandDetection();
  if (mode === "pick") resetPin(); // 사람 고르기로 돌아가면 비밀번호부터 다시
  finderOpen = mode === "finder";
  if (finderOpen) resetFinder();
  settingsPanel = null;
  menu = null;
  detail = null;
  ownerMenuOpen = false;
  closeTextInput();
  countdownStart = null;
  previewPolys = [];
  // 화면을 바꿀 때 이전 손동작이 이어지지 않게
  grabbing = false;
  if (mode === "book") {
    if (!bookOwner) bookOwner = me; // 처음엔 내 콜렉트북
    bookScroll = bookScrollTarget = bookMaxScroll(); // 가장 최근(맨 아래)부터
  }
}

// 손 인식은 홈(손가락 보강)과 보드(손 조작)에서만 돌림
//   콜렉트북·설정·찾아보기에선 멈춰서 화면(스크롤 등)이 더 부드럽게
let handDetecting = true;
// 손 인식 — 필요한 화면(홈·보드)에서만, 정해진 간격으로 한 번씩 돌림
//   (계속 돌리는 detectStart 대신 detect를 직접 불러서, 콜렉트북·설정·찾아보기에선 쉬게)
const HAND_HZ = 15; // 초당 손 인식 횟수 (클수록 부드럽지만 무거움)
function startHandLoop() {
  if (!handPose || typeof handPose.detect !== "function") {
    handPose.detectStart(video, (results) => (hands = results)); // 예전 방식
    return;
  }
  const loop = async () => {
    const need = mode === "home" || mode === "board";
    if (need && video && video.elt.readyState >= 2) {
      try {
        const res = await handPose.detect(video);
        hands = res || [];
      } catch (e) {
        console.warn("손 인식 실패", e);
      }
    } else if (!need) hands = [];
    setTimeout(loop, need ? 1000 / HAND_HZ : 300);
  };
  loop();
}

function updateHandDetection() {
  return; // 멈췄다 다시 켜면 손 인식이 안 돌아오는 경우가 있어서, 항상 켜 둠
  const need = mode === "home" || mode === "board";
  if (!handPose || need === handDetecting) return;
  try {
    if (need) handPose.detectStart(video, (results) => (hands = results));
    else if (handPose.detectStop) {
      handPose.detectStop();
      hands = [];
    } else return;
    handDetecting = need;
  } catch (e) {
    console.warn("손 인식 켜기/끄기 실패", e);
  }
}

function toggleBoard() {
  setMode("board");
}

let lastPressAt = -9999;
let justDragged = false;

// 콜렉트북: 끌지 않고 클릭만 했을 때 크게 보기 열고 닫기
function mouseReleased() {
  if (finderOpen) {
    justDragged = false;
    return;
  }
  if (mode !== "book") return;
  if (justDragged) {
    justDragged = false;
    return;
  }
  if (buttonAt(mouseX, mouseY)) return;
  if (detail) {
    if (overRect(detailDeleteRect) && canEdit(detail)) {
      deleteCapture(detail);
    }
    detail = null; // 크게 보기 닫기
    return;
  }
  const tab = bookTabAt(mouseX, mouseY);
  if (tab === "toggle") {
    ownerMenuOpen = !ownerMenuOpen; // 지금 주인 버튼: 펼치기/접기
    return;
  }
  if (tab) {
    bookOwner = tab; // 다른 콜렉트북으로
    ownerMenuOpen = false;
    bookScroll = bookScrollTarget = bookMaxScroll();
    return;
  }
  if (ownerMenuOpen) {
    ownerMenuOpen = false; // 펼친 상태에서 다른 곳을 누르면 접기만
    return;
  }
  const i = bookIndexAt(mouseX, mouseY);
  if (i >= 0) {
    detail = bookStickers()[i];
    wheelDiag.applied = "detail 열림(클릭)";
  }
}

function mousePressed() {
  // 한 번 클릭이 두 번 들어오는 경우 막기
  if (millis() - lastPressAt < 250) return;
  lastPressAt = millis();

  if (mode === "pick") {
    const u = pickerAt(mouseX, mouseY);
    if (u) startPin(u); // 이름을 누르면 비밀번호 입력
    return;
  }

  const btn = buttonAt(mouseX, mouseY);
  if (btn === "finder") {
    toggleFinder();
    return;
  }
  if (btn) {
    setMode(btn);
    return;
  }

  const sb = finderOpen ? null : settingsButtonAt(mouseX, mouseY);
  if (sb === "logout") {
    logout();
    return;
  }
  if (sb === "extdl") {
    downloadExtension();
    return;
  }
  if (sb === "ext" || sb === "help") {
    settingsPanel = settingsPanel === sb ? null : sb; // 오른쪽 종이 펼치기/접기 (하나만)
    settingsScroll = 0;
    return;
  }

  if (finderOpen) {
    // 찾아보기 화면: 클릭으로는 아무것도 안 함 (결과 스티커 끌어서 내보내기만)
    justDragged = false;
    return;
  }

  if (mode === "book") {
    // 콜렉트북은 손을 뗄 때 처리 (누르자마자 열면 끌어다 놓기와 겹침)
    justDragged = false;
    return;
  }

  if (mode !== "board") return;

  const item = menuItemAt(mouseX, mouseY);
  if (item === "삭제") {
    deleteCapture(menu.cap);
    menu = null;
    return;
  }
  if (item === "텍스트") {
    const cap = menu.cap;
    openTextInput(cap, menu.x, menu.y + MENU.h + 8);
    menu = null;
    return;
  }
  if (textInput) return; // 입력창 밖 클릭은 입력창만 닫힘

  // 스티커 클릭 → 메뉴 열기, 빈 곳 클릭 → 메뉴 닫기
  const hit = stickerAt(mouseX, mouseY, true); // 메뉴는 내 스티커에만
  if (hit) {
    menu = {
      cap: hit,
      items: menuItems(hit), // 메뉴를 연 순간의 버튼 구성을 고정 (열려 있는 동안 안 바뀜)
      x: constrain(
        mouseX + 8,
        0,
        width - MENU.w * MENU_COUNT - 6 * (MENU_COUNT - 1),
      ),
      y: constrain(mouseY + 8, 0, height - MENU.h),
    };
  } else {
    menu = null;
  }
}

function drawUI() {
  if (mode === "pick") return;
  noStroke();
  fill(mode === "home" ? 255 : 120);
  textFont("sans-serif");
  textSize(14);
  textAlign(LEFT, BOTTOM);

  // 아래쪽 안내 글씨는 없앰 (그 자리에 상태 표시)

  drawHint(); // 안내 문구: 화면 정중앙, 글자마다 투박한 바탕

  // 보드: 상태표시 창 옆에 오늘 날짜
  // 보드: 왼쪽 위 설정 버튼 옆에 오늘 날짜 (버튼과 같은 높이 가운데)
  // (오늘 날짜는 책 위 인덱스 탭으로 표시 — drawBookBackground)

  // 왼손·오른손·저장소 상태 줄은 없앰
}

// ─────────────────────────────────────────────
// 상태 표시 한 줄: 글자 모양을 따라 투박하게 오려낸 흰 바탕 + 검은 글씨
//   바탕 모양은 숫자를 0으로 바꾼 문장으로 만들어 저장해 둠
//   (숫자가 계속 바뀌어도 매번 새로 계산하지 않게 → 가벼움)
// ─────────────────────────────────────────────
const STATUS_SIZE = 14; // 글자 크기
const STATUS_PAD = 0.5; // 바탕이 글자 밖으로 나오는 정도 (글자 크기 × 이 값)
const STATUS_ROUGH = 0.14; // 윤곽선 투박함
const STATUS_ITEM_GAP = 10; // 묶음 사이 간격
const STATUS_RES = 2; // 바탕 모양 계산 해상도
let statusPanelW = 0;
const roughShapeCache = new Map();

function roughLineShape(str) {
  return roughShape(str, STATUS_SIZE, 400, STATUS_PAD, STATUS_ROUGH);
}

// 글자 모양을 따라 투박하게 오려낸 바탕 모양 (크기·굵기·여백·투박함을 정할 수 있음)
function roughShape(str, size, weight, padRatio, roughRatio) {
  const STATUS_SIZE = size,
    STATUS_PAD = padRatio,
    STATUS_ROUGH = roughRatio;
  const key = [
    size,
    weight,
    padRatio,
    roughRatio,
    str.replace(/[0-9]/g, "0"),
  ].join("|");
  if (roughShapeCache.has(key)) return roughShapeCache.get(key);
  const S = STATUS_SIZE * STATUS_RES;
  const pad = ceil(S * STATUS_PAD) + 3;
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  const text0 = str.replace(/[0-9]/g, "0");
  const font = weight + " " + S + "px Pretendard";
  ctx.font = font;
  const m = ctx.measureText(text0);
  const asc = ceil(m.actualBoundingBoxAscent);
  const desc = ceil(m.actualBoundingBoxDescent);
  cv.width = ceil(m.width) + pad * 2;
  cv.height = asc + desc + pad * 2;
  ctx.font = font;
  ctx.fillStyle = "#000";
  ctx.fillText(text0, pad, pad + asc);

  const w = cv.width,
    h = cv.height;
  const d = ctx.getImageData(0, 0, w, h).data;
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] > 100 ? 1 : 0;
  // 줄 전체를 한 덩어리로: 크게 부풀린 뒤 가장 큰 덩어리만
  mask = dilateFast(mask, w, h, round(S * STATUS_PAD));
  const parts = components(mask, w, h);
  mask = fillHoles(parts.length ? parts[0].mask : mask, w, h);
  let pts = traceOutline(mask, w, h).map((p) => ({
    x: (p.x + 0.5) / STATUS_RES,
    y: (p.y + 0.5) / STATUS_RES,
  }));
  pts = simplifyClosed(pts, STATUS_SIZE * STATUS_ROUGH);
  pts = chaikin(pts);

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of pts) {
    minX = min(minX, p.x);
    minY = min(minY, p.y);
    maxX = max(maxX, p.x);
    maxY = max(maxY, p.y);
  }
  const shape = {
    pts: pts.map((p) => ({ x: p.x - minX, y: p.y - minY })),
    textX: pad / STATUS_RES - minX, // 글자 시작 위치 (바탕 기준)
    baseY: (pad + asc) / STATUS_RES - minY, // 글자 바닥선 위치 (바탕 기준)
    w: maxX - minX,
    h: maxY - minY,
  };
  if (roughShapeCache.size > 200) roughShapeCache.clear();
  roughShapeCache.set(key, shape);
  return shape;
}

// 빠른 부풀리기: 가로로 한 번, 세로로 한 번 (사각형 모양으로 부풀어서 더 각짐)
function dilateFast(m, w, h, r) {
  const tmp = new Uint8Array(m.length);
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) {
    let count = 0;
    const row = y * w;
    for (let x = 0; x < min(r, w); x++) count += m[row + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) count += m[row + x + r];
      if (x - r - 1 >= 0) count -= m[row + x - r - 1];
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < min(r, h); y++) count += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) count += tmp[(y + r) * w + x];
      if (y - r - 1 >= 0) count -= tmp[(y - r - 1) * w + x];
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

// 마름모 모양 부풀리기 (한 칸씩 r번) — 모서리를 깎아서 덜 네모나게
function dilateDiamond(m, w, h, r) {
  let cur = m;
  for (let k = 0; k < r; k++) {
    const out = cur.slice();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (cur[i]) continue;
        if (
          (x > 0 && cur[i - 1]) ||
          (x < w - 1 && cur[i + 1]) ||
          (y > 0 && cur[i - w]) ||
          (y < h - 1 && cur[i + w])
        )
          out[i] = 1;
      }
    cur = out;
  }
  return cur;
}

function drawRoughLine(str, x, y) {
  const sh = roughLineShape(str);
  noStroke();
  fill(255);
  drawingContext.beginPath();
  sh.pts.forEach((p, i) =>
    i
      ? drawingContext.lineTo(x + p.x, y + p.y)
      : drawingContext.moveTo(x + p.x, y + p.y),
  );
  drawingContext.closePath();
  drawingContext.fill();
  fill(0);
  textFont("Pretendard");
  textStyle(NORMAL);
  textSize(STATUS_SIZE);
  textAlign(LEFT, BASELINE);
  text(str, x + sh.textX, y + sh.baseY);
  return sh;
}

// ─────────────────────────────────────────────
// 안내 문구 — 화면 정중앙에, 로고처럼 글자마다 투박하게 오려낸 바탕
//   바탕 색 = 웹캠 화면은 흰색, 흰 바탕 화면은 고른 사람 색 / 글씨는 흰색 (흰색·연한 색 바탕이면 검정)
// ─────────────────────────────────────────────
const HINT_SIZE = 22; // 글자 크기
const HINT_MS = 2000; // 보여주는 시간
const HINT_FADE = 300; // 사라질 때 흐려지는 시간
const HINT_PAD = 0.24; // 바탕이 글자 밖으로 나오는 정도
const HINT_ROUGH = 0.09; // 윤곽선 투박함
const HINT_GAP = 0.12; // 글자 사이 간격
const HINT_SPACE = 0.45; // 띄어쓰기 간격
const HINT_RES = 2;
const hintCache = new Map();

function roughTextImage(str, bg) {
  const key = bg + "|" + str;
  if (hintCache.has(key)) return hintCache.get(key);

  const S = HINT_SIZE * HINT_RES;
  const pad = ceil(S * HINT_PAD) + 4;
  const fg =
    DARK_TEXT_COLORS.includes(bg) || bg === "#ffffff" ? "#000" : "#fff";
  const pieces = [];
  for (const ch of Array.from(str)) {
    if (ch === " ") {
      pieces.push({ space: true });
      continue;
    }
    const cv = document.createElement("canvas");
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    const font = "700 " + S + "px Pretendard";
    ctx.font = font;
    const m = ctx.measureText(ch);
    const asc = ceil(max(m.actualBoundingBoxAscent, S * 0.72)); // 한글 높이 맞추기
    const desc = ceil(max(m.actualBoundingBoxDescent, S * 0.1));
    cv.width = ceil(max(m.width, S * 0.3)) + pad * 2;
    cv.height = asc + desc + pad * 2;
    ctx.font = font;
    ctx.fillStyle = "#fff";
    ctx.fillText(ch, pad, pad + asc);
    const w = cv.width,
      h = cv.height;
    const d = ctx.getImageData(0, 0, w, h).data;
    let mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] > 100 ? 1 : 0;
    // 둥글게 부풀리기는 느려서: 사각형 부풀리기 두 번(작게 + 대각선 느낌)으로 빠르게
    const r = round(S * HINT_PAD);
    mask = dilateFast(mask, w, h, round(r * 0.7));
    mask = dilateDiamond(mask, w, h, round(r * 0.45));
    const parts = components(mask, w, h);
    if (!parts.length) {
      pieces.push({ space: true });
      continue;
    }
    // 점이 떨어진 글자(…, ·)도 한 덩어리로
    let merged = new Uint8Array(w * h);
    for (const p of parts)
      for (let i = 0; i < merged.length; i++) if (p.mask[i]) merged[i] = 1;
    if (parts.length > 1) {
      // 떨어진 조각 사이를 메움 (빠른 닫기)
      const rc = round(S * 0.2);
      merged = dilateFast(merged, w, h, rc);
      merged = dilateFast(
        merged.map((v) => 1 - v),
        w,
        h,
        rc,
      ).map((v) => 1 - v);
    }
    const mc = components(merged, w, h);
    merged = fillHoles(mc.length ? mc[0].mask : merged, w, h);
    let pts = traceOutline(merged, w, h).map((p) => ({
      x: p.x + 0.5,
      y: p.y + 0.5,
    }));
    pts = chaikin(simplifyClosed(pts, S * HINT_ROUGH));
    let minX = Infinity,
      maxX = -Infinity;
    for (const q of pts) {
      minX = min(minX, q.x);
      maxX = max(maxX, q.x);
    }
    pieces.push({ cv, pts, h, asc, minX, bw: maxX - minX });
  }

  // 한 줄로 배치
  const gap = S * HINT_GAP;
  const real = pieces.filter((p) => !p.space);
  if (!real.length) return null;
  const maxAsc = max(...real.map((p) => p.asc));
  let x = 0;
  const placed = [];
  for (const p of pieces) {
    if (p.space) {
      x += S * HINT_SPACE;
      continue;
    }
    placed.push({ ...p, offX: x - p.minX, y: maxAsc - p.asc });
    x += p.bw + gap;
  }
  let totalH = 0;
  for (const p of placed) totalH = max(totalH, p.y + p.h);

  const out = document.createElement("canvas");
  out.width = ceil(x - gap);
  out.height = ceil(totalH);
  const o = out.getContext("2d");
  for (const p of placed) {
    o.fillStyle = bg;
    o.beginPath();
    p.pts.forEach((q, i) =>
      i ? o.lineTo(q.x + p.offX, q.y + p.y) : o.moveTo(q.x + p.offX, q.y + p.y),
    );
    o.closePath();
    o.fill();
    // 흰 글자 모양을 글씨 색으로 바꿔 얹기
    const t = document.createElement("canvas");
    t.width = p.cv.width;
    t.height = p.cv.height;
    const tc = t.getContext("2d");
    tc.drawImage(p.cv, 0, 0);
    tc.globalCompositeOperation = "source-in";
    tc.fillStyle = fg;
    tc.fillRect(0, 0, t.width, t.height);
    o.drawImage(t, p.offX, p.y);
  }
  if (hintCache.size > 60) hintCache.clear();
  hintCache.set(key, out);
  return out;
}

function drawHint() {
  if (!hint) return;
  const age = millis() - hintTime;
  if (age >= hintDur) return;
  // 웹캠 화면(홈)은 흰 바탕, 흰 바탕 화면(보드·콜렉트북·설정)은 내 색 바탕
  let bg;
  if (mode === "home")
    bg = "#ffffff"; // 웹캠 화면: 흰 바탕 + 검은 글씨
  else if (mode === "pick" || !me)
    bg = "#000000"; // 사람 고르기 전
  else bg = userColor(me); // 흰 바탕 화면: 내 색
  const img = roughTextImage(hint, bg);
  if (!img) return;
  let w = img.width / HINT_RES;
  let h = img.height / HINT_RES;
  // 화면보다 길면 줄여서
  const k = min(1, (width - 48) / w);
  w *= k;
  h *= k;
  const ctx = drawingContext;
  ctx.save();
  ctx.globalAlpha = constrain((hintDur - age) / HINT_FADE, 0, 1); // 끝날 때 흐려짐
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, width / 2 - w / 2, height / 2 - h / 2, w, h);
  ctx.restore();
}

// ─────────────────────────────────────────────
// 자동 오려내기 (사람)
// ─────────────────────────────────────────────
// MediaPipe 버전 고정 (버전마다 사용법이 달라서)
const MP_VER = "0.10.14";
const MP_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@" + MP_VER;
const PERSON_MODEL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite";

const SEG_W = 640; // 분할할 때 쓰는 프레임 폭 (작을수록 빠름)
const GRID = 2; // 외곽선 계산 격자 (프레임 px 단위, 작을수록 정밀하지만 느림)
const MIN_PART = 0.15; // 가장 큰 사람의 15%보다 작은 덩어리는 잡티로 보고 버림
const MAX_PARTS = 4; // 한 스티커에 담을 최대 덩어리(사람) 수
const ACCESSORY_REACH = 12; // "기타"(액세서리) 영역은 몸에서 이 거리(px) 안에 있을 때만 포함
const HOLE_KEEP = 0.02; // 덩어리 크기의 2% 이상인 빈 곳(팔과 몸 사이 등)은 뚫어서 배경 제거
const OUTLINE_SMOOTH = 2; // 외곽선을 부드럽게 다듬는 횟수
const OUTLINE_SIMPLIFY = 1.0; // 외곽선 점 줄이기 (px, 클수록 단순)
const OUTLINE_RELAX = 4; // 계단 모양을 이웃 점과 평균 내서 펴는 횟수 (클수록 매끈)

let personSeg = null;
let mpLib = null,
  mpVision = null; // MediaPipe 라이브러리 (찾아보기 모델도 같이 씀)
let segReady = false;
let segError = false;
let cutting = false;
let frozenFrame = null;

// GPU로 먼저 시도하고, 안 되면 CPU로
async function mpCreate(Task, opts) {
  try {
    return await Task.createFromOptions(mpVision, {
      ...opts,
      baseOptions: { ...opts.baseOptions, delegate: "GPU" },
    });
  } catch (e) {
    console.warn("GPU 실패, CPU로 다시 시도", e);
    return await Task.createFromOptions(mpVision, {
      ...opts,
      baseOptions: { ...opts.baseOptions, delegate: "CPU" },
    });
  }
}

async function initSegmenters() {
  try {
    const mp = await import(MP_URL + "/vision_bundle.mjs");
    const vision = await mp.FilesetResolver.forVisionTasks(MP_URL + "/wasm");
    mpLib = mp;
    mpVision = vision;
    personSeg = await mpCreate(mp.ImageSegmenter, {
      baseOptions: { modelAssetPath: PERSON_MODEL },
      runningMode: "IMAGE",
      outputCategoryMask: true,
      outputConfidenceMasks: true, // 사람일 확률 → 가장자리를 부드럽게 잡는 데 씀
    });
    segReady = true;
  } catch (e) {
    console.error("오려내기 모델을 불러오지 못했어요", e);
    segError = true;
  }
}

function startCutout() {
  if (cutting) return;
  if (!segReady) {
    showHint(
      segError
        ? "오려내기 모델을 불러오지 못했어요"
        : "모델을 불러오는 중이에요",
    );
    return;
  }
  if (!video.elt.videoWidth) return;

  // 누른 순간의 화면을 멈춰서 저장 (원본 해상도, 뒤집기 전)
  frozenFrame = document.createElement("canvas");
  frozenFrame.width = CAM_W;
  frozenFrame.height = CAM_H;
  frozenFrame.getContext("2d").drawImage(video.elt, 0, 0, CAM_W, CAM_H);

  cutting = true;
  // "오려내는 중" 화면을 한 번 그린 다음 무거운 계산 시작
  setTimeout(() => {
    try {
      const polys = cutoutOutline(frozenFrame);
      if (polys && polys.length) captureLasso(polys, frozenFrame);
      else showHint("사람을 찾지 못했어요");
    } catch (e) {
      console.error(e);
      showHint("오려내기에 실패했어요");
    }
    cutting = false;
  }, 60);
}

// ── 단계별 함수 (Enter 캡처와 미리보기가 같이 씀) ──
// 격자 정보: cell = 격자 한 칸 크기(프레임 px)
function gridOf(cell) {
  return { cell, gw: ceil(CAM_W / cell), gh: ceil(CAM_H / cell) };
}

// 분할용 작은 프레임 (canvas를 넘기면 재사용)
function makeSmall(frame, canvas) {
  const c = canvas || document.createElement("canvas");
  c.width = SEG_W;
  c.height = round((CAM_H / CAM_W) * SEG_W);
  c.getContext("2d").drawImage(frame, 0, 0, c.width, c.height);
  return c;
}

// 마스크 → 격자
function sampleToGrid(G, data, mw, mh, test) {
  const out = new Uint8Array(G.gw * G.gh);
  for (let y = 0; y < G.gh; y++) {
    const my = min(mh - 1, floor(((y + 0.5) * G.cell * mh) / CAM_H));
    for (let x = 0; x < G.gw; x++) {
      const mx = min(mw - 1, floor(((x + 0.5) * G.cell * mw) / CAM_W));
      if (test(data[my * mw + mx])) out[y * G.gw + x] = 1;
    }
  }
  return out;
}

// 사람 영역
// 분류: 0 배경, 1 머리카락, 2 몸 피부, 3 얼굴 피부, 4 옷, 5 기타(액세서리 등)
// "기타"는 배경 사물이 섞여 들어오기 쉬워서, 몸에 바로 붙어 있는 것만 인정
function segPerson(small, G) {
  let person = null,
    other = null,
    coreCat = null;
  personSeg.segment(small, (res) => {
    const m = res.categoryMask;
    const data = m.getAsUint8Array();
    coreCat = sampleToGrid(G, data, m.width, m.height, (v) => v >= 1 && v <= 4);
    other = sampleToGrid(G, data, m.width, m.height, (v) => v === 5);
    // 사람일 확률(= 1 - 배경 확률)을 부드럽게 보간해서 0.5 기준으로 자름
    // → 칸 단위로 끊긴 계단 대신 매끈한 경계
    const cm = res.confidenceMasks;
    if (cm && cm.length) {
      const bg = cm[0];
      person = sampleSmooth(
        G,
        bg.getAsFloat32Array(),
        bg.width,
        bg.height,
        (p) => p < 0.5,
      );
    }
  });
  if (!coreCat) return null;
  if (!person) person = coreCat.slice();
  // "기타"(액세서리 등)로 분류된 곳은 몸 근처일 때만 남김 (멀리 떨어진 배경 사물 제거)
  const near = dilateFast(
    coreCat,
    G.gw,
    G.gh,
    max(1, round(ACCESSORY_REACH / G.cell)),
  );
  for (let i = 0; i < person.length; i++)
    if (other[i] && !near[i] && !coreCat[i]) person[i] = 0;
  return person;
}

// 마스크를 격자 칸 가운데에서 양선형 보간으로 읽음 (가장자리가 부드러워짐)
function sampleSmooth(G, data, mw, mh, test) {
  const out = new Uint8Array(G.gw * G.gh);
  for (let y = 0; y < G.gh; y++) {
    const fy = ((y + 0.5) * G.cell * mh) / CAM_H - 0.5;
    const y0 = constrain(floor(fy), 0, mh - 1),
      y1 = min(mh - 1, y0 + 1);
    const ty = constrain(fy - y0, 0, 1);
    for (let x = 0; x < G.gw; x++) {
      const fx = ((x + 0.5) * G.cell * mw) / CAM_W - 0.5;
      const x0 = constrain(floor(fx), 0, mw - 1),
        x1 = min(mw - 1, x0 + 1);
      const tx = constrain(fx - x0, 0, 1);
      const a = data[y0 * mw + x0],
        b = data[y0 * mw + x1];
      const c = data[y1 * mw + x0],
        d = data[y1 * mw + x1];
      const v =
        (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
      if (test(v)) out[y * G.gw + x] = 1;
    }
  }
  return out;
}

// 외곽선 점을 앞뒤 점과 평균 내서 계단 모양을 폄
function relax(pts, times) {
  let cur = pts;
  for (let k = 0; k < times; k++) {
    const n = cur.length;
    cur = cur.map((p, i) => {
      const a = cur[(i - 1 + n) % n],
        b = cur[(i + 1) % n];
      return { x: (a.x + p.x * 2 + b.x) / 4, y: (a.y + p.y * 2 + b.y) / 4 };
    });
  }
  return cur;
}

// ── 손가락 보강 ──────────────────────────────
// 사람 인식은 해상도가 낮아서 브이처럼 가는 손가락 끝이 잘림
// → 손 인식으로 찾은 손가락 마디를 따라 손가락 굵기만큼 칠해서 합침
const FINGER_WIDTH = 0.11; // 손가락 반지름 = 손 크기(손목~중지 뿌리) × 이 값
const FINGER_TIP_EXTRA = 0.6; // 손가락 끝 점 너머로 반지름의 이만큼 더 늘림 (끝이 뭉툭하게 잘리지 않게)
const HAND_CHAINS = [
  [0, 1, 2, 3, 4], // 엄지
  [5, 6, 7, 8], // 검지
  [9, 10, 11, 12], // 중지
  [13, 14, 15, 16], // 약지
  [17, 18, 19, 20], // 새끼
];
const PALM = [0, 1, 5, 9, 13, 17];

function addHandShapes(all, G) {
  for (const l of ["Left", "Right"]) {
    const f = handState[l].info;
    if (!f || !f.raw || f.raw.length < 21) continue;
    const k = f.raw;
    const r = f.size * FINGER_WIDTH;

    // 손바닥
    fillPolygonGrid(
      all,
      G,
      PALM.map((i) => k[i]),
    );
    // 손가락 마디마다 둥근 막대
    for (const chain of HAND_CHAINS) {
      for (let i = 0; i < chain.length - 1; i++) {
        const a = k[chain[i]];
        let b = k[chain[i + 1]];
        if (i === chain.length - 2) {
          // 마지막 마디는 끝 쪽으로 조금 더 늘림
          const dx = b.x - a.x,
            dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          b = {
            x: b.x + (dx / len) * r * FINGER_TIP_EXTRA,
            y: b.y + (dy / len) * r * FINGER_TIP_EXTRA,
          };
        }
        fillCapsuleGrid(all, G, a, b, r);
      }
    }
  }
}

// 격자에 a~b를 잇는 반지름 r짜리 둥근 막대를 칠함 (프레임 좌표)
function fillCapsuleGrid(m, G, a, b, r) {
  const { gw, gh, cell } = G;
  const x0 = max(0, floor((min(a.x, b.x) - r) / cell));
  const x1 = min(gw - 1, ceil((max(a.x, b.x) + r) / cell));
  const y0 = max(0, floor((min(a.y, b.y) - r) / cell));
  const y1 = min(gh - 1, ceil((max(a.y, b.y) + r) / cell));
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1;
  for (let y = y0; y <= y1; y++) {
    const py = (y + 0.5) * cell;
    for (let x = x0; x <= x1; x++) {
      const px = (x + 0.5) * cell;
      const t = Math.max(
        0,
        Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2),
      );
      const ex = px - (a.x + t * dx),
        ey = py - (a.y + t * dy);
      if (ex * ex + ey * ey <= r * r) m[y * gw + x] = 1;
    }
  }
}

// 격자에 다각형을 칠함 (프레임 좌표)
function fillPolygonGrid(m, G, pts) {
  const { gw, gh, cell } = G;
  let y0 = Infinity,
    y1 = -Infinity,
    x0 = Infinity,
    x1 = -Infinity;
  for (const p of pts) {
    x0 = min(x0, p.x);
    x1 = max(x1, p.x);
    y0 = min(y0, p.y);
    y1 = max(y1, p.y);
  }
  for (let y = max(0, floor(y0 / cell)); y <= min(gh - 1, ceil(y1 / cell)); y++)
    for (
      let x = max(0, floor(x0 / cell));
      x <= min(gw - 1, ceil(x1 / cell));
      x++
    )
      if (pointInPolygon((x + 0.5) * cell, (y + 0.5) * cell, pts))
        m[y * gw + x] = 1;
}

// 합친 격자 → 떨어진 덩어리별 외곽선들 (거울 좌표)
function buildPolys(all, G, px) {
  const { gw, gh, cell } = G;
  // 다듬기: 틈 메우기 → 떨어진 덩어리(사람)별로 나누기
  const g = closeMask(all, gw, gh, max(1, round(4 / cell)));
  const parts = components(g, gw, gh);
  if (!parts.length) return [];
  // 가장 큰 덩어리의 MIN_PART 비율보다 작은 건 잡티로 보고 버림
  const keep = parts
    .filter((p) => p.size >= parts[0].size * MIN_PART)
    .slice(0, MAX_PARTS);

  // 덩어리마다: 안쪽 구멍 채우기 → 외곽선 → 부드럽게 → 점 줄이기 → 거울 좌표
  const toPoly = (mask) => {
    let pts = traceOutline(mask, gw, gh);
    if (pts.length < 8) return null;
    pts = pts.map((p) => ({ x: (p.x + 0.5) * cell, y: (p.y + 0.5) * cell }));
    pts = relax(pts, OUTLINE_RELAX); // 계단 펴기
    for (let i = 0; i < OUTLINE_SMOOTH; i++) pts = chaikin(pts);
    pts = simplifyClosed(pts, OUTLINE_SIMPLIFY);
    return pts.map((p) => ({ x: CAM_W - p.x, y: p.y }));
  };

  const polys = [];
  const holes = [];
  for (const part of keep) {
    // 작은 구멍만 메우고, 팔과 몸 사이처럼 큰 빈 곳은 배경이니 뚫어둠
    const { filled, bigHoles } = splitHoles(
      part.mask,
      gw,
      gh,
      part.size * HOLE_KEEP,
      px,
      cell,
    );
    const outer = toPoly(filled);
    if (!outer) continue;
    polys.push(outer);
    for (const hm of bigHoles) {
      const hp = toPoly(hm);
      if (hp) holes.push(hp);
    }
  }
  polys.holes = holes; // 뚫린 곳 외곽선들
  return polys;
}

// Enter 캡처: 프레임에서 사람 영역을 찾아 외곽선들로 돌려줌
function cutoutOutline(frame) {
  const G = gridOf(GRID);
  const small = makeSmall(frame);
  const all = segPerson(small, G);
  if (!all) return null;
  addHandShapes(all, G);
  return buildPolys(all, G, framePixels(small, G));
}

// ─────────────────────────────────────────────
// 미리보기 — 잘릴 영역을 다음 스티커 테두리 색 점선으로 계속 보여줌
// ─────────────────────────────────────────────
let preview = true; // P 키로 켜고 끄기
const PREVIEW_MS = 250; // 영역 갱신 간격 (클수록 가벼움)
const PREVIEW_CELL = 6; // 미리보기 외곽선 정밀도 (실제 캡처는 GRID=4, 클수록 가벼움)
const PREVIEW_WEIGHT = 3; // 점선 두께 (화면 px)
const COUNTDOWN_MS = 3000; // Enter 후 촬영까지

let nextColor = null; // 다음 스티커 테두리 색 = 점선 색
let previewPolys = [];
let previewAt = 0;
let previewSmall = null; // 미리보기용 작은 프레임 (재사용)
let countdownStart = null; // Enter 누른 시각

// 지금 화면에서 잘릴 영역 외곽선 계산
function computePreview(cell) {
  const G = gridOf(cell);
  // 같은 캔버스를 계속 재사용 (사파리는 버린 캔버스 메모리를 늦게 돌려줘서
  //   0.15초마다 새로 만들면 메모리가 계속 쌓여 화면이 멈출 수 있음)
  if (!previewSmall) previewSmall = document.createElement("canvas");
  const small = makeSmall(video.elt, previewSmall);
  const all = segPerson(small, G);
  if (!all) return [];
  addHandShapes(all, G);
  return buildPolys(all, G, framePixels(small, G));
}

function updatePreview() {
  if (!segReady || cutting || !video.elt.videoWidth) return;
  const now = millis();

  // 카운트다운 끝 → 찰칵
  if (countdownStart !== null && now - countdownStart >= COUNTDOWN_MS) {
    countdownStart = null;
    previewPolys = [];
    startCutout();
    return;
  }

  // 미리보기를 껐어도 카운트다운 중에는 보여줌
  if (!preview && countdownStart === null) {
    previewPolys = [];
    return;
  }
  if (now - previewAt > PREVIEW_MS) {
    previewAt = now;
    previewPolys = computePreview(PREVIEW_CELL);
  }
}

function startCountdown() {
  if (countdownStart !== null || cutting) return;
  if (!segReady) {
    showHint(
      segError
        ? "오려내기 모델을 불러오지 못했어요"
        : "모델을 불러오는 중이에요",
    );
    return;
  }
  countdownStart = millis();
}

function drawPreview(v) {
  if (!cutting && previewPolys.length) {
    push();
    translate(v.ox, v.oy);
    scale(v.s);
    const s = v.s;
    noFill();
    stroke(nextColor); // 투명도 없이 다음 스티커 테두리 색 그대로
    strokeWeight(PREVIEW_WEIGHT / s);
    strokeJoin(ROUND);
    drawingContext.setLineDash([12 / s, 8 / s]);
    drawingContext.lineDashOffset = -frameCount / s; // 점선이 천천히 흐름
    for (const poly of previewPolys.concat(previewPolys.holes || [])) {
      beginShape();
      for (const p of poly) vertex(p.x, p.y);
      endShape(CLOSE);
    }
    drawingContext.setLineDash([]);
    pop();
  }

  // 카운트다운 숫자
  if (countdownStart !== null) {
    const left = ceil((COUNTDOWN_MS - (millis() - countdownStart)) / 1000);
    noStroke();
    fill(255);
    textFont("Pretendard");
    textStyle(BOLD);
    textSize(160);
    textAlign(CENTER, CENTER);
    drawingContext.shadowColor = "rgba(0,0,0,0.35)";
    drawingContext.shadowBlur = 24;
    text(max(1, left), width / 2, height / 2);
    drawingContext.shadowBlur = 0;
    textStyle(NORMAL);
  }
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ── 마스크 다듬기 ────────────────────────────
function dilate(m, w, h, r) {
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      for (let yy = max(0, y - r); yy <= min(h - 1, y + r); yy++)
        for (let xx = max(0, x - r); xx <= min(w - 1, x + r); xx++)
          out[yy * w + xx] = 1;
    }
  return out;
}

function erode(m, w, h, r) {
  const inv = m.map((v) => 1 - v);
  return dilate(inv, w, h, r).map((v) => 1 - v);
}

// 작은 틈을 메움
function closeMask(m, w, h, r) {
  // 빠른 방식: 가로·세로로 부풀렸다가 같은 만큼 줄임
  const grown = dilateFast(m, w, h, r);
  return dilateFast(
    grown.map((v) => 1 - v),
    w,
    h,
    r,
  ).map((v) => 1 - v);
}

// 떨어져 있는 덩어리들을 큰 것부터 [{ mask, size }]로
function components(m, w, h) {
  const label = new Int32Array(m.length);
  const sizes = [0];
  let cur = 0;
  const stack = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || label[i]) continue;
    cur++;
    let size = 0;
    stack.push(i);
    label[i] = cur;
    while (stack.length) {
      const j = stack.pop();
      size++;
      const x = j % w,
        y = (j - x) / w;
      if (x > 0 && m[j - 1] && !label[j - 1]) {
        label[j - 1] = cur;
        stack.push(j - 1);
      }
      if (x < w - 1 && m[j + 1] && !label[j + 1]) {
        label[j + 1] = cur;
        stack.push(j + 1);
      }
      if (y > 0 && m[j - w] && !label[j - w]) {
        label[j - w] = cur;
        stack.push(j - w);
      }
      if (y < h - 1 && m[j + w] && !label[j + w]) {
        label[j + w] = cur;
        stack.push(j + w);
      }
    }
    sizes.push(size);
  }
  const out = [];
  for (let k = 1; k <= cur; k++) {
    out.push({ id: k, size: sizes[k] });
  }
  out.sort((a, b) => b.size - a.size);
  // 잡티가 많아도 느려지지 않게 큰 것 몇 개만 마스크로 만듦
  return out.slice(0, MAX_PARTS * 2).map((o) => ({
    size: o.size,
    mask: Uint8Array.from(label, (v) => (v === o.id ? 1 : 0)),
  }));
}

// 바깥과 이어지지 않은 빈 곳(팔과 몸 사이 구멍 등)을 채움
// seedBottom = false: 아래 테두리는 막힌 걸로 봄 (몸 아래쪽이 화면 끝에 걸쳐 있을 때,
//   몸 사이 아래로 열린 곳도 "몸 안쪽"으로 찾기 위해)
function fillHoles(m, w, h, seedBottom = true) {
  const outside = new Uint8Array(m.length);
  const stack = [];
  const push = (i) => {
    if (!m[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    if (seedBottom) push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const j = stack.pop();
    const x = j % w,
      y = (j - x) / w;
    if (x > 0) push(j - 1);
    if (x < w - 1) push(j + 1);
    if (y > 0) push(j - w);
    if (y < h - 1) push(j + w);
  }
  return outside.map((v) => 1 - v);
}

// 덩어리 안의 빈 곳 중 작은 건 메우고, minSize 이상인 큰 빈 곳은 따로 돌려줌
// 덩어리 안의 빈 곳 정리
//   작은 구멍 → 메움 / 큰 빈 곳 → 배경이면 뚫고, 사물(손에 든 컵 등)이면 메움
//   사람 인식은 손에 든 물건을 "배경"으로 보고 구멍을 내기 쉬워서,
//   빈 곳의 색이 사람 바로 바깥 배경 색과 다르면 사물로 보고 스티커에 남김
//   px: 프레임 색을 읽는 함수 (없으면 예전처럼 큰 빈 곳은 다 뚫음)
const FILL_INSIDE = true; // true: 실루엣 안쪽 빈 곳(아래로 열린 곳 포함)은 색 상관없이 전부 채움 — 가장 간단·확실
//                          false: 아래 색 비교로 배경 같은 곳만 뚫음
const OBJECT_COLOR_DIST = 42; // 배경 색과 이만큼 이내면 "배경 같은 색" (RGB 거리)
const OBJECT_BG_FRAC = 0.5; // 빈 곳 중 배경 같은 색이 이 비율보다 적으면 사물로 봄
const OBJECT_RING = 14; // 사람 바깥 이 거리(px) 안을 배경 색 표본으로 씀

function splitHoles(m, w, h, minSize, px, cell) {
  const enclosed = fillHoles(m, w, h); // 사방이 막힌 빈 곳까지 채운 모양
  const withBottom = fillHoles(m, w, h, false); // 아래로 열린 빈 곳까지
  const cand = withBottom.map((v, i) => (v && !m[i] ? 1 : 0));
  const filled = m.slice();
  const bigHoles = [];

  // 배경 색 표본: 사람 바로 바깥 띠
  let ring = null;
  const ringColors = () => {
    if (ring) return ring;
    ring = [];
    const near = dilateFast(m, w, h, max(1, round(OBJECT_RING / (cell || 1))));
    const idx = [];
    for (let i = 0; i < m.length; i++)
      if (near[i] && !withBottom[i]) idx.push(i);
    const step = max(1, floor(idx.length / 300));
    for (let k = 0; k < idx.length; k += step)
      ring.push(px(idx[k] % w, floor(idx[k] / w)));
    return ring;
  };
  const looksLikeObject = (mask) => {
    const bg = ringColors();
    if (!bg.length) return false;
    const idx = [];
    for (let i = 0; i < mask.length; i++) if (mask[i]) idx.push(i);
    const step = max(1, floor(idx.length / 300));
    let n = 0,
      bgLike = 0;
    const T2 = OBJECT_COLOR_DIST * OBJECT_COLOR_DIST;
    for (let k = 0; k < idx.length; k += step) {
      const c = px(idx[k] % w, floor(idx[k] / w));
      n++;
      for (const b of bg) {
        const dr = c[0] - b[0],
          dg = c[1] - b[1],
          db = c[2] - b[2];
        if (dr * dr + dg * dg + db * db < T2) {
          bgLike++;
          break;
        }
      }
    }
    return n > 0 && bgLike / n < OBJECT_BG_FRAC;
  };

  const fillIn = (mask) => {
    for (let i = 0; i < filled.length; i++) if (mask[i]) filled[i] = 1;
  };
  for (const hc of components(cand, w, h)) {
    let touchesBottom = false;
    for (let x = 0; x < w; x++)
      if (hc.mask[(h - 1) * w + x]) {
        touchesBottom = true;
        break;
      }
    if (!touchesBottom && hc.size < minSize) {
      fillIn(hc.mask); // 작은 구멍은 메움 (예전과 같음)
      continue;
    }
    if (FILL_INSIDE) {
      fillIn(hc.mask); // 실루엣 안쪽이면 무조건 스티커에 남김
      continue;
    }
    if (px && hc.size >= 3 && looksLikeObject(hc.mask)) {
      fillIn(hc.mask); // 사물 → 스티커에 남김
      continue;
    }
    if (!touchesBottom) bigHoles.push(hc.mask); // 배경 구멍 → 뚫음
    // 아래로 열린 배경은 원래처럼 바깥으로 둠
  }
  // 큰 빈 곳도 바깥 외곽선 계산에는 채워진 걸로 봐야 하니 채운 모양을 씀
  for (const hm of bigHoles) fillIn(hm);
  return { filled, bigHoles };
}

// 작은 분할용 프레임의 색을 격자 칸 단위로 읽는 함수
function framePixels(small, G) {
  const ctx = small.getContext("2d", { willReadFrequently: true });
  const d = ctx.getImageData(0, 0, small.width, small.height).data;
  const sx = small.width / CAM_W,
    sy = small.height / CAM_H;
  return (gx, gy) => {
    const x = min(small.width - 1, floor((gx + 0.5) * G.cell * sx));
    const y = min(small.height - 1, floor((gy + 0.5) * G.cell * sy));
    const i = (y * small.width + x) * 4;
    return [d[i], d[i + 1], d[i + 2]];
  };
}

// 덩어리의 바깥 테두리를 한 바퀴 따라가며 점을 모음 (Moore 이웃 추적)
function traceOutline(m, w, h) {
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1;
  let start = -1;
  for (let i = 0; i < m.length; i++)
    if (m[i]) {
      start = i;
      break;
    }
  if (start < 0) return [];
  const sx = start % w,
    sy = (start - sx) / w;
  // 시계 방향 8방향 (서쪽부터)
  const D = [
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
  ];
  const out = [{ x: sx, y: sy }];
  let px = sx,
    py = sy;
  let back = 0; // 들어온 쪽(빈 칸) 방향
  const limit = m.length * 4;
  for (let n = 0; n < limit; n++) {
    let found = false;
    for (let i = 1; i <= 8; i++) {
      const d = (back + i) % 8;
      const nx = px + D[d][0],
        ny = py + D[d][1];
      if (at(nx, ny)) {
        back = (d + 4 + 1) % 8; // 새 칸에서 볼 때, 직전에 확인한 빈 칸 쪽
        px = nx;
        py = ny;
        found = true;
        break;
      }
    }
    if (!found) break; // 한 칸짜리
    if (px === sx && py === sy) break;
    out.push({ x: px, y: py });
  }
  return out;
}

// 각진 계단을 부드러운 곡선으로
function chaikin(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i],
      b = pts[(i + 1) % pts.length];
    out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
    out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
  }
  return out;
}

// 거의 일직선인 점들을 줄임 (Douglas–Peucker)
function simplifyClosed(pts, eps) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length);
  const segDist = (p, a, b) => {
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (!l2) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2),
    );
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };
  const rec = (i0, i1) => {
    let md = 0,
      mi = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = segDist(pts[i], pts[i0], pts[i1]);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > eps) {
      keep[mi] = 1;
      rec(i0, mi);
      rec(mi, i1);
    }
  };
  const half = floor(pts.length / 2);
  keep[0] = keep[half] = 1;
  rec(0, half);
  // 뒤쪽 절반 (마지막 점 → 처음 점까지)
  const tail = pts.slice(half).concat([pts[0]]);
  const keepTail = new Uint8Array(tail.length);
  const rec2 = (i0, i1) => {
    let md = 0,
      mi = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = segDist(tail[i], tail[i0], tail[i1]);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > eps) {
      keepTail[mi] = 1;
      rec2(i0, mi);
      rec2(mi, i1);
    }
  };
  rec2(0, tail.length - 1);
  for (let i = 1; i < tail.length - 1; i++) if (keepTail[i]) keep[half + i] = 1;
  return pts.filter((_, i) => keep[i]);
}

// ─────────────────────────────────────────────
// 끌어다 놓기 — 콜렉트북 스티커를 다른 창(인스타 DM, 카톡, 바탕화면 등)으로
//   캔버스 그림은 끌 수 없어서, 마우스 아래 스티커 위에 거의 투명한 <img>를 겹쳐 두고
//   그 이미지를 끌면 테두리 없이 오려낸 사진만 투명 배경 PNG로 넘어가게 함
// ─────────────────────────────────────────────
const DRAG_GHOST_MAX = 220; // 끄는 동안 마우스에 붙어 보이는 미리보기 최대 크기
let dragTargets = [];
let dragEl = null; // 겹쳐 두는 <img>
let dragGhost = null; // 끌 때 보이는 작은 미리보기 <img>
let dragCap = null; // 지금 <img>가 올라가 있는 스티커
let dragging = false;
let overlayHeld = false; // <img> 위에서 마우스를 누르고 있는지

function setupDragOverlay() {
  dragEl = document.createElement("img");
  dragEl.draggable = true;
  dragEl.alt = "sticker";
  Object.assign(dragEl.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    width: "0px",
    height: "0px",
    opacity: "0.01", // 0이면 끌기가 안 되는 브라우저가 있어서 아주 살짝만
    cursor: "grab",
    display: "none",
    zIndex: 5,
  });
  dragEl.addEventListener("mousedown", () => (overlayHeld = true));
  window.addEventListener("mouseup", () => (overlayHeld = false));
  dragEl.addEventListener("dragstart", onStickerDragStart);
  dragEl.addEventListener("dragend", () => {
    dragging = false;
    overlayHeld = false;
  });
  document.body.appendChild(dragEl);

  dragGhost = new Image(); // 끌 때 보이는 작은 미리보기
}

// 매 프레임: 마우스 아래 스티커 위에 <img>를 옮겨 둠
function updateDragOverlay() {
  if (!dragEl) setupDragOverlay();
  if (dragging || overlayHeld) return; // 누르고 있거나 끄는 중엔 그대로

  let hit = null;
  // 콜렉트북 주인 고르기 버튼 위에서는 스티커 끌기를 띄우지 않음
  if (
    finderOpen
      ? !textInput
      : mode === "book" &&
        !textInput &&
        !bookTabAt(mouseX, mouseY) &&
        !ownerMenuOpen
  ) {
    for (const t of dragTargets) {
      const r = t.rect;
      if (
        mouseX < r.x ||
        mouseX > r.x + r.w ||
        mouseY < r.y ||
        mouseY > r.y + r.h
      )
        continue;
      // 사각형 안이어도 스티커 모양 안일 때만 (투명한 곳은 제외)
      const f = r.w / t.c.w;
      const lx = t.c.x + (mouseX - r.x) / f;
      const ly = t.c.y + (mouseY - r.y) / f;
      const inside = polysOf(t.c).some((p) => pointInPolygon(lx, ly, p));
      const inHole = (t.c.holes || []).some((p) => pointInPolygon(lx, ly, p));
      if (inside && !inHole) hit = t;
    }
  }

  if (!hit) {
    dragEl.style.display = "none";
    dragCap = null;
    return;
  }
  if (hit && !exportDataURL(hit.c)) hit = null; // PNG를 못 만드는 스티커는 끌기 생략
  if (!hit) {
    dragEl.style.display = "none";
    dragCap = null;
    return;
  }
  if (
    dragCap !== hit.c ||
    (hit.c.exportObjURL && dragEl.src !== hit.c.exportObjURL)
  ) {
    dragCap = hit.c;
    // 사파리: 다른 브라우저(크롬의 인스타 창)에서도 열리는 data 주소를 씀
    //         (blob 주소는 사파리 안에서만 열려서 크롬 쪽 확장 프로그램이 못 읽음)
    // 크롬: 파일처럼 다뤄지는 blob 주소
    dragEl.src = IS_SAFARI
      ? hit.c.exportURL
      : hit.c.exportObjURL || hit.c.exportURL;
    prepareGhost(hit.c);
    if (dragGhost.src !== hit.c.ghostURL) dragGhost.src = hit.c.ghostURL;
  }
  const r = hit.rect;
  Object.assign(dragEl.style, {
    display: "block",
    left: r.x + "px",
    top: r.y + "px",
    width: r.w + "px",
    height: r.h + "px",
  });
}

// 사파리는 끌기 데이터를 직접 넣으면 오히려 이미지가 안 넘어감
// → 사파리에선 브라우저 기본 "이미지 끌기"를 그대로 쓰고, 미리보기 모양만 바꿈
const IS_SAFARI = /^((?!chrome|chromium|android|crios|fxios).)*safari/i.test(
  navigator.userAgent,
);

function onStickerDragStart(e) {
  if (!dragCap) return;
  dragging = true;
  justDragged = true; // 끌기 끝난 뒤 클릭으로 처리되지 않게
  const c = dragCap;
  const url = exportDataURL(c);
  const name = "sticker_" + dayKeyOf(c) + "_" + c.id + ".png";
  const dt = e.dataTransfer;

  if (IS_SAFARI) {
    setGhost(dt, c);
    return;
  }

  dt.effectAllowed = "copy";

  // 1) 크롬: 바탕화면·Finder 등에 PNG 파일로 떨어지게
  try {
    dt.setData("DownloadURL", "image/png:" + name + ":" + url);
  } catch (err) {}
  // 2) 인스타그램용 크롬 확장 프로그램이 알아보는 표시
  dt.setData("application/x-hand-sticker", url);
  // 3) 이미지를 받는 웹·앱용
  dt.setData("text/uri-list", url);
  dt.setData("text/html", '<img src="' + url + '" alt="sticker">');
  // 4) 파일을 받는 곳용 (브라우저에 따라 무시될 수 있음)
  try {
    if (c.exportBlob)
      dt.items.add(new File([c.exportBlob], name, { type: "image/png" }));
  } catch (err) {}

  setGhost(dt, c);
}

// 마우스에 붙어 보이는 미리보기 (원본은 너무 커서 작게)
// 사파리는 화면 밖 canvas로는 미리보기를 못 만들어서, 미리 불러둔 작은 <img>를 씀
function prepareGhost(c) {
  if (c.ghostURL) return;
  const src = c.exportCanvas;
  const k = min(1, DRAG_GHOST_MAX / max(src.width, src.height));
  const cv = document.createElement("canvas");
  cv.width = round(src.width * k);
  cv.height = round(src.height * k);
  cv.getContext("2d").drawImage(src, 0, 0, cv.width, cv.height);
  c.ghostURL = cv.toDataURL("image/png");
  c.ghostW = cv.width;
  c.ghostH = cv.height;
}

function setGhost(dt, c) {
  if (dragGhost.src !== c.ghostURL || !dragGhost.complete) return; // 아직 준비 안 됐으면 기본 모양
  dt.setDragImage(dragGhost, c.ghostW / 2, c.ghostH / 2);
}

// 내보내는 PNG: 테두리 없이 오려낸 사진만, 투명 배경 (스티커마다 한 번만 만들어 둠)
function exportDataURL(c) {
  if (c.exportURL) return c.exportURL;
  if (c.exportFailed) return null;
  try {
    return makeExport(c);
  } catch (e) {
    console.warn("PNG 만들기 실패", e);
    c.exportFailed = true;
    return null;
  }
}

function makeExport(c) {
  const cv = document.createElement("canvas");
  cv.width = c.w;
  cv.height = c.h;
  cv.getContext("2d").drawImage(c.img.canvas, 0, 0, c.w, c.h);
  c.exportCanvas = cv;
  c.exportURL = cv.toDataURL("image/png");
  cv.toBlob((b) => {
    c.exportBlob = b;
    c.exportObjURL = URL.createObjectURL(b);
  }, "image/png");
  return c.exportURL;
}

// ─────────────────────────────────────────────
// 사람 고르기 화면
// ─────────────────────────────────────────────
// 사람마다 다른 찌그러진 모양 (칸 안에서 0~1 비율 좌표, 매번 같은 모양)
const PICKER_SHAPES = [
  // 나영
  [
    [0.15, 0.12],
    [0.94, 0],
    [1, 0.17],
    [0.96, 0.87],
    [0.82, 1],
    [0.05, 0.8],
    [0, 0.48],
  ],
  // 도희
  [
    [0.08, 0],
    [0.7, 0.06],
    [1, 0.3],
    [0.9, 1],
    [0.32, 0.93],
    [0, 0.72],
  ],
  // 민서
  [
    [0, 0.18],
    [0.36, 0],
    [0.92, 0.1],
    [1, 0.62],
    [0.78, 1],
    [0.12, 0.9],
  ],
  // 민솔
  [
    [0.1, 0.06],
    [0.58, 0],
    [0.97, 0.14],
    [0.88, 0.74],
    [1, 1],
    [0.22, 0.95],
    [0, 0.5],
  ],
  // 재인
  [
    [0.04, 0.22],
    [0.26, 0.02],
    [1, 0.08],
    [0.93, 0.56],
    [0.7, 1],
    [0, 0.86],
  ],
];

function pickerRects() {
  const w = 150,
    h = 150,
    gap = 28;
  const total = USERS.length * w + (USERS.length - 1) * gap;
  const x0 = (width - total) / 2;
  const y = height / 2 - h / 2 + 30;
  return USERS.map((u, i) => {
    const x = x0 + i * (w + gap);
    const pts = PICKER_SHAPES[i % PICKER_SHAPES.length].map(([px, py]) => ({
      x: x + px * w,
      y: y + py * h,
    }));
    return { u, x, y, w, h, pts };
  });
}

function pickerAt(mx, my) {
  if (mode !== "pick") return null;
  const r = pickerRects().find((r) => pointInPolygon(mx, my, r.pts));
  return r ? r.u : null;
}

function drawPicker() {
  background(255);
  textFont("Pretendard");
  textStyle(BOLD);
  noStroke();
  fill(0);
  textAlign(CENTER, CENTER);
  textSize(30); // 사람 이름과 같은 크기
  text("누구세요?", width / 2, height / 2 - 150);

  const hoverU = pickerAt(mouseX, mouseY);
  for (const r of pickerRects()) {
    const hover = hoverU === r.u || (pinUser && pinUser.id === r.u.id); // 고른 사람은 색으로 채워 둠
    // 스티커처럼: 그 사람 색 굵은 테두리, 올리면 색으로 채움
    const ctx = drawingContext;
    const pPath = () => {
      ctx.beginPath();
      r.pts.forEach((p, i) =>
        i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y),
      );
      ctx.closePath();
    };
    uiShadow(ctx, pPath, r.u.col, BORDER_WEIGHT);
    stroke(r.u.col);
    strokeWeight(BORDER_WEIGHT);
    strokeJoin(MITER);
    fill(hover ? color(r.u.col) : 255);
    beginShape();
    for (const p of r.pts) vertex(p.x, p.y);
    endShape(CLOSE);
    noStroke();
    fill(hover ? textColorFor(r.u.col) : 0);
    textSize(30);
    text(r.u.name, r.x + r.w / 2, r.y + r.h / 2);
    shineInPath(ctx, pPath, shineProgress(), {
      x: r.x - 8,
      y: r.y - 8,
      w: r.w + 16,
      h: r.h + 16,
    });
  }
  textStyle(NORMAL);

  drawPinEntry(); // 고른 사람이 있으면 아래에 비밀번호 칸

  if (!storageReady && !storageError && storageRemote) {
    fill(150);
    textSize(14);
    text("스티커 불러오는 중…", width / 2, height - 60);
  }
}

const ME_KEY = "sidiker_me"; // 이 기기에서 마지막으로 고른 사람 (새로고침해도 유지)

// ─────────────────────────────────────────────
// 비밀번호 — 이름을 고르면 아래에 4칸이 나오고, 생일 4자리를 입력해야 들어감
//   숫자 키로 입력 · Backspace 지우기 · 같은 이름 한 번 더 누르면 취소 · 다른 이름을 누르면 그 사람으로
// ─────────────────────────────────────────────
const PIN_LEN = 4;
let pinUser = null; // 비밀번호 입력 중인 사람
let pinDigits = ""; // 지금까지 입력한 숫자
let pinWrongAt = -9999; // 틀린 시각 (칸이 흔들림)
let pinChecking = false;

function resetPin() {
  pinUser = null;
  pinDigits = "";
  pinChecking = false;
}

function startPin(u) {
  if (pinChecking) return;
  if (pinUser && pinUser.id === u.id) {
    resetPin(); // 같은 이름을 한 번 더 누르면 취소
    return;
  }
  pinUser = u;
  pinDigits = "";
}

function pinKey() {
  if (!pinUser || pinChecking) return;
  if (keyCode === BACKSPACE) {
    pinDigits = pinDigits.slice(0, -1);
    return;
  }
  // 숫자: 위쪽 숫자 줄 또는 오른쪽 숫자 패드 (한글 입력 상태여도 됨)
  let d = null;
  if (keyCode >= 48 && keyCode <= 57) d = String(keyCode - 48);
  else if (keyCode >= 96 && keyCode <= 105) d = String(keyCode - 96);
  if (d === null || pinDigits.length >= PIN_LEN) return;
  pinDigits += d;
  if (pinDigits.length === PIN_LEN) checkPin();
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(str),
  );
  return Array.from(new Uint8Array(buf), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function checkPin() {
  const u = pinUser;
  if (!window.crypto || !crypto.subtle) {
    showHint("https 주소(또는 127.0.0.1)에서 열어 주세요");
    pinDigits = "";
    return;
  }
  pinChecking = true;
  const ok = (await sha256Hex("sidiker:" + u.id + ":" + pinDigits)) === u.pin;
  pinChecking = false;
  if (pinUser !== u) return; // 확인하는 사이 다른 사람을 골랐으면 무시
  if (ok) {
    resetPin();
    pickUser(u);
  } else {
    pinWrongAt = millis();
    pinDigits = "";
    showHint("비밀번호가 틀렸어요");
  }
}

const PIN_BAR = { w: 150, h: 36 }; // 비밀번호 바 크기
const PIN_LABEL_GAP = 20; // 안내 문구와 바 사이 간격 (px)

function pinBarRect() {
  const pr = pickerRects()[0];
  return {
    x: width / 2 - PIN_BAR.w / 2,
    y: pr.y + pr.h + 72, // 이름 칸들 아래, 안내 문구 밑
    w: PIN_BAR.w,
    h: PIN_BAR.h,
  };
}

// 고른 사람 색 바 하나 + 흰 글씨 (노랑·연두는 검은 글씨)
//   입력한 자리는 ●, 남은 자리는 _ 로 보여줌 (숫자는 안 보이게)
function drawPinEntry() {
  if (!pinUser) return;
  const col = pinUser.col;
  const r = pinBarRect();
  const ctx = drawingContext;

  // 안내 문구
  noStroke();
  fill(0);
  textFont("Pretendard");
  textStyle(BOLD);
  textSize(18);
  textAlign(CENTER, BASELINE);
  text(
    pinUser.name + "의 생일 4자리를 입력해 주세요",
    width / 2,
    r.y - PIN_LABEL_GAP,
  );

  // 틀리면 잠깐 좌우로 흔들림
  const age = millis() - pinWrongAt;
  const x = r.x + (age < 400 ? sin(age * 0.09) * 10 * (1 - age / 400) : 0);
  const path = () => {
    ctx.beginPath();
    ctx.rect(x, r.y, r.w, r.h);
  };
  uiShadow(ctx, path, col, 0.01);
  fill(col);
  rect(x, r.y, r.w, r.h);

  // ● ● _ _
  const marks = Array.from({ length: PIN_LEN }, (_, i) =>
    i < pinDigits.length ? "●" : "_",
  ).join("   ");
  fill(textColorFor(col));
  textStyle(BOLD);
  textSize(16);
  textAlign(CENTER, CENTER);
  text(marks, x + r.w / 2, r.y + r.h / 2);
  textStyle(NORMAL);
  shineInPath(ctx, path, shineProgress(), { x, y: r.y, w: r.w, h: r.h });
}

function pickUser(u) {
  me = u.id;
  try {
    localStorage.setItem(ME_KEY, u.id);
  } catch (e) {}
  nextColor = u.col; // 미리보기 점선도 내 색
  bookOwner = me;
  mode = "home";
  updateHandDetection();
  showHint(u.name + "(으)로 시작해요");
}

// ─────────────────────────────────────────────
// 콜렉트북 탭: [모두] [나영] [도희] [민서] [민솔] [재인]
// ─────────────────────────────────────────────
let bookOwner = null;
let detailDeleteRect = null;

function overRect(r) {
  return (
    !!r &&
    mouseX > r.x &&
    mouseX < r.x + r.w &&
    mouseY > r.y &&
    mouseY < r.y + r.h
  );
}

function bookTabs() {
  return [{ key: "all", label: "모두", col: null }].concat(
    USERS.map((u) => ({ key: u.id, label: u.name, col: u.col })),
  );
}

// ── 콜렉트북 주인 고르기: 오른쪽 위 [콜렉트북] 버튼 밑
//   평소엔 지금 보고 있는 콜렉트북 주인만 보이고, 누르면 아래로 나머지 선택지가 펼쳐짐
let ownerMenuOpen = false;
const OWNER_GAP = 10; // 버튼 사이 세로 간격

function ownerLabel(key) {
  return key === "all" ? "모두" : userOf(key).name;
}

function ownerColor(key) {
  return key === "all" ? "#ffffff" : userOf(key).col;
}

// 오른쪽 끝을 콜렉트북 버튼에 맞춘 버튼 하나의 위치
function ownerButtonAt(label, y) {
  const sh = roughShape(label, BTN_TEXT, 700, BTN_PAD, BTN_ROUGH);
  const right = width - BTN.margin;
  return { label, sh, x: right - sh.w, y, w: sh.w, h: sh.h };
}

// [지금 주인 ▾] + (펼쳤으면) 나머지 선택지들
function ownerSwitchRects() {
  const book = buttonRects().find((b) => b.key === "book");
  let y = book.y + book.h + OWNER_GAP + BTN_STROKE;
  const main = {
    key: "toggle",
    owner: bookOwner,
    ...ownerButtonAt(ownerLabel(bookOwner) + " ▾", y),
  };
  const out = [main];
  if (ownerMenuOpen) {
    y += main.h + OWNER_GAP;
    for (const t of bookTabs()) {
      if (t.key === bookOwner) continue;
      const r = { key: t.key, owner: t.key, ...ownerButtonAt(t.label, y) };
      out.push(r);
      y += r.h + OWNER_GAP;
    }
  }
  return out;
}

// 마우스 아래 버튼: "toggle"(지금 주인), 사람 id, "all", 없으면 null
function bookTabAt(mx, my) {
  if (mode !== "book" || detail) return null;
  for (const r of ownerSwitchRects()) {
    if (mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h) return r.key;
  }
  return null;
}

function drawOwnerSwitch() {
  const ctx = drawingContext;
  const hoverKey = bookTabAt(mouseX, mouseY);
  for (const r of ownerSwitchRects()) {
    // 그 사람 색으로 채움 ("모두"는 흰색), 마우스를 올리면 검정
    let bg = ownerColor(r.owner);
    let fg =
      DARK_TEXT_COLORS.includes(bg) || bg === "#ffffff" ? "#000" : "#fff";
    if (hoverKey === r.key) {
      bg = "#000";
      fg = "#fff";
    }
    const path = () => {
      ctx.beginPath();
      r.sh.pts.forEach((p, i) =>
        i ? ctx.lineTo(r.x + p.x, r.y + p.y) : ctx.moveTo(r.x + p.x, r.y + p.y),
      );
      ctx.closePath();
    };
    uiShadow(ctx, path, bg, BTN_STROKE);
    path();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineJoin = "round";
    ctx.lineWidth = BTN_STROKE;
    ctx.strokeStyle = "#000";
    ctx.stroke();
    noStroke();
    fill(fg);
    textFont("Pretendard");
    textStyle(BOLD);
    textSize(BTN_TEXT);
    textAlign(LEFT, BASELINE);
    text(r.label, r.x + r.sh.textX, r.y + r.sh.baseY);
    textStyle(NORMAL);
    shineInPath(ctx, path, shineProgress(), {
      x: r.x - 4,
      y: r.y - 4,
      w: r.w + 8,
      h: r.h + 8,
    });
  }
}

// 제목 ("나영의 콜렉트북" 등)
function drawBookTitle() {
  const title =
    bookOwner === "all"
      ? "모두의 콜렉트북"
      : userOf(bookOwner).name + "의 콜렉트북";
  noStroke();
  fill(0);
  textFont("Pretendard");
  textStyle(BOLD);
  textSize(30); // "누구세요?"와 같은 크기
  textAlign(LEFT, BASELINE);
  text(title, bookLayout().marginX, BTN.margin + BTN.h + 58); // 맨 왼쪽 스티커 칸과 왼쪽 맞춤
  textStyle(NORMAL);
}

// ─────────────────────────────────────────────
// 공용 저장소 (Supabase)
//   설정 방법은 "Supabase 설정 방법.txt" 참고
//   주소와 키는 config.js 에 적어 둠 → sketch.js를 새로 바꿔 끼워도 연결이 안 풀림
//   config.js가 없거나 비어 있으면 예전처럼 이 브라우저에만 저장됨
// ─────────────────────────────────────────────
const SB_CONFIG =
  (typeof window !== "undefined" && window.SIDIKER_CONFIG) || {};
const SUPABASE_URL = SB_CONFIG.supabaseUrl || ""; // 예: "https://abcdefgh.supabase.co"
const SUPABASE_KEY = SB_CONFIG.supabaseKey || ""; // anon public / publishable 키 (공개돼도 되는 키)
const BUCKET = "stickers";
const TABLE = "stickers";

let sb = null;
const storageRemote = !!(SUPABASE_URL && SUPABASE_KEY);
let storageReady = false;
let storageError = false;
let storageErrorMsg = ""; // 실패 이유 (상태 표시창에 보여줌)

function storageStatus() {
  if (!storageRemote) return "이 브라우저만 (설정 필요)";
  if (storageError) return "연결 실패 — " + storageErrorMsg;
  return storageReady ? "공용 저장소 연결됨" : "연결 중";
}

// 테두리 색 → 사람 (예전 스티커 나눠주기용)
function ownerFromColor(col) {
  const u = USERS.find(
    (u) => u.col.toLowerCase() === String(col || "").toLowerCase(),
  );
  return u ? u.id : USERS[0].id;
}

async function initStorage() {
  if (!storageRemote) {
    localLoad(); // 예전 방식
    return;
  }
  try {
    const mod =
      await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    sb = mod.createClient(SUPABASE_URL, SUPABASE_KEY);
    await syncFromRemote();
    storageReady = true;
    subscribeRemote();
    setInterval(syncFromRemote, 30000); // 실시간 연결이 끊겨도 30초마다 맞춤
    migrateLocal(); // 이 브라우저에만 있던 예전 스티커를 공용 저장소로
    cleanupAudioFiles(); // 예전에 올린 녹음 파일 지우기 (한 번만)
  } catch (e) {
    console.error("공용 저장소 연결 실패", e);
    storageError = true;
    storageErrorMsg = explainStorageError(e);
    showHint("저장소 연결 실패: " + storageErrorMsg);
  }
}

// 흔한 실패 이유를 알아보기 쉽게
function explainStorageError(e) {
  const msg = String((e && (e.message || e.error_description || e.hint)) || e);
  const code = e && e.code;
  if (
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|could not find the table/i.test(msg)
  )
    return "stickers 표가 없어요 (SQL을 실행했는지 확인)";
  if (code === "42501" || /permission denied|row-level security/i.test(msg))
    return "권한이 없어요 (SQL의 policy 부분이 실행됐는지 확인)";
  if (/Invalid API key|No API key|JWT|apikey/i.test(msg))
    return "키가 틀렸어요 (SUPABASE_KEY 확인)";
  if (/Failed to fetch|NetworkError|ERR_NAME|fetch/i.test(msg))
    return "주소에 접속이 안 돼요 (SUPABASE_URL·인터넷·프로젝트 일시정지 확인)";
  if (/import|module/i.test(msg))
    return "Supabase 라이브러리를 못 불러왔어요 (인터넷 확인)";
  return (code ? "[" + code + "] " : "") + msg.slice(0, 60);
}

function publicUrl(path) {
  if (!path || !sb) return null;
  return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

// 저장소의 한 줄(row) → 화면에서 쓰는 스티커
function applyRow(row) {
  const d = row.data || {};
  const existing = captures.find((c) => c.id === row.id);
  if (existing) {
    if (existing === activeCap) return; // 내가 옮기는 중인 건 덮어쓰지 않음
    if (existing._dirty) return; // 아직 저장 안 끝난 내 변경이 있으면 기다림
    Object.assign(existing, d);
    return;
  }
  if (pendingLoads.has(row.id)) return;
  pendingLoads.add(row.id);
  loadRemoteImage(
    publicUrl(row.image_path),
    (img) => {
      pendingLoads.delete(row.id);
      if (captures.find((c) => c.id === row.id)) return;
      captures.push({
        ...d,
        id: row.id,
        owner: row.owner,
        createdAt: row.created_at,
        createdLocal: row.created_local,
        imagePath: row.image_path,
        img,
        placed: true,
      });
      captures.sort((a, b) => (a.z || a.id) - (b.z || b.id));
    },
    () => {
      pendingLoads.delete(row.id);
      console.warn("스티커 이미지를 못 불러왔어요", row.image_path);
    },
  );
}
const pendingLoads = new Set();

// 공용 저장소 사진을 내려받아 이 페이지 주소(blob:)로 불러옴
//   사파리는 다른 주소 사진을 캔버스에 그리면 "오염된 캔버스"가 돼서
//   PNG 내보내기·찾아보기 읽기에서 오류가 날 수 있음 → 내려받아 쓰면 항상 안전
async function loadRemoteImage(url, ok, fail) {
  try {
    const res = await fetch(url, { mode: "cors", cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const objURL = URL.createObjectURL(await res.blob());
    loadImage(
      objURL,
      (img) => {
        URL.revokeObjectURL(objURL);
        ok(img);
      },
      (e) => {
        URL.revokeObjectURL(objURL);
        fail(e);
      },
    );
  } catch (e) {
    fail(e);
  }
}

async function syncFromRemote() {
  const { data, error } = await sb.from(TABLE).select("*").order("id");
  if (error) throw error;
  const ids = new Set(data.map((r) => r.id));
  for (const row of data) applyRow(row);
  // 다른 곳에서 지워진 스티커 정리 (아직 올리는 중인 내 새 스티커는 제외)
  captures = captures.filter(
    (c) => ids.has(c.id) || c._uploading || !c.imagePath,
  );
}

function subscribeRemote() {
  sb.channel("stickers-live")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: TABLE },
      (p) => {
        if (p.eventType === "DELETE") {
          const id = p.old && p.old.id;
          captures = captures.filter((c) => c.id !== id);
          if (detail && detail.id === id) detail = null;
        } else if (p.new) {
          applyRow(p.new);
        }
      },
    )
    .subscribe();
}

// 화면 정보 중 저장할 것만
function stickerData(c) {
  return {
    x: c.x,
    y: c.y,
    w: c.w,
    h: c.h,
    pts: c.pts,
    polys: c.polys || null,
    holes: c.holes || null,
    col: c.col,
    cx: c.cx,
    cy: c.cy,
    sc: c.sc,
    rot: c.rot || 0, // 보드 위 각도 (라디안)
    text: c.text || "",
    label: c.label || null,
    bubble: c.bubble || null,
    toBook: !!c.toBook,
    z: c.z !== undefined ? c.z : c.id,
  };
}

function dataURLToBlob(url) {
  const [head, b64] = url.split(",");
  const type = /data:([^;]+)/.exec(head)[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

function stickerPNGBlob(c) {
  if (c.data) return Promise.resolve(dataURLToBlob(c.data));
  return new Promise((res) => c.img.canvas.toBlob(res, "image/png"));
}

// 스티커 저장 — 같은 스티커의 저장은 순서대로 하나씩
function saveCapture(c) {
  if (!c) return;
  if (!storageRemote) return localSave(c);
  c._dirty = true;
  c._saveChain = (c._saveChain || Promise.resolve())
    .then(() => uploadSticker(c))
    .catch((e) => {
      console.error(e);
      showHint("저장에 실패했어요");
    })
    .finally(() => {
      c._dirty = false;
    });
  return c._saveChain;
}

async function uploadSticker(c) {
  if (!sb) await waitFor(() => sb || storageError);
  if (!sb) throw new Error("저장소 연결 안 됨");
  const owner = c.owner || me;

  // 1) 스티커 사진 (처음 한 번만)
  if (!c.imagePath) {
    c._uploading = true;
    const path = owner + "/" + c.id + ".png";
    const blob = await stickerPNGBlob(c);
    const { error } = await sb.storage
      .from(BUCKET)
      .upload(path, blob, { contentType: "image/png", upsert: true });
    if (error) throw error;
    c.imagePath = path;
  }
  // 2) 정보 저장
  const { error } = await sb.from(TABLE).upsert({
    id: c.id,
    owner,
    created_at: c.createdAt,
    created_local: c.createdLocal,
    image_path: c.imagePath,
    data: stickerData(c),
  });
  c._uploading = false;
  if (error) throw error;
}

function waitFor(fn, ms = 15000) {
  return new Promise((res) => {
    const t0 = Date.now();
    const tick = () =>
      fn() || Date.now() - t0 > ms ? res() : setTimeout(tick, 200);
    tick();
  });
}

function deleteStored(c) {
  dbDelete(c.id).catch(() => {}); // 이 브라우저에 남은 사본도 지움 (다시 올라가지 않게)
  if (!storageRemote) return;
  if (!sb) return;
  const files = [c.imagePath].filter(Boolean);
  sb.from(TABLE)
    .delete()
    .eq("id", c.id)
    .then(({ error }) => error && console.error(error));
  if (files.length) sb.storage.from(BUCKET).remove(files).catch(console.error);
}

// 녹음 기능을 없애면서, 저장소에 남아 있던 녹음 파일을 지움 (이 브라우저에서 한 번만)
async function cleanupAudioFiles() {
  if (localStorage.getItem("hl_audio_cleaned") === "1") return;
  try {
    let removed = 0;
    for (const u of USERS) {
      const { data, error } = await sb.storage
        .from(BUCKET)
        .list(u.id, { limit: 1000 });
      if (error) throw error;
      const audio = (data || [])
        .filter((f) => /\.(webm|m4a|mp4|ogg|wav)$/i.test(f.name))
        .map((f) => u.id + "/" + f.name);
      if (audio.length) {
        const { error: e2 } = await sb.storage.from(BUCKET).remove(audio);
        if (e2) throw e2;
        removed += audio.length;
      }
    }
    localStorage.setItem("hl_audio_cleaned", "1");
    if (removed) console.log("녹음 파일 " + removed + "개를 지웠어요");
  } catch (e) {
    console.error("녹음 파일 정리 실패", e);
  }
}

// 이 브라우저(IndexedDB)에만 있던 예전 스티커를 테두리 색에 맞는 사람 것으로 올림
// 이 브라우저(IndexedDB)에만 있는 스티커를 공용 저장소로 올림
//   저장소 설정이 빠진 채로 쓰는 동안 만든 스티커도 다음에 연결되면 자동으로 올라감
//   한 번 올린(또는 확인한) 스티커 id는 기억해서, 공용 저장소에서 지운 걸 다시 올리지 않음
const MIGRATED_KEY = "hl_migrated_ids";

async function migrateLocal() {
  let recs = [];
  try {
    recs = (await dbGetAll()) || [];
  } catch (e) {
    return; // 이 브라우저 저장소가 없으면 할 일 없음
  }
  let handled = new Set();
  try {
    handled = new Set(JSON.parse(localStorage.getItem(MIGRATED_KEY) || "[]"));
  } catch (e) {}
  const remember = () => {
    try {
      localStorage.setItem(MIGRATED_KEY, JSON.stringify([...handled]));
    } catch (e) {}
  };
  // 이미 공용 저장소에 있는 건 확인만
  for (const r of recs)
    if (captures.find((c) => c.id === r.id)) handled.add(r.id);
  const todo = recs.filter((r) => r.data && !handled.has(r.id));
  remember();
  if (!todo.length) return;
  showHint(
    "이 브라우저에만 있던 스티커 " +
      todo.length +
      "개를 공용 저장소로 올리는 중…",
    5000,
  );
  let done = 0;
  for (const r of todo) {
    const made = new Date(r.id);
    const c = {
      id: r.id,
      owner: r.owner || ownerFromColor(r.col),
      createdAt: r.createdAt || made.toISOString(),
      createdLocal: r.createdLocal || formatLocal(made),
      data: r.data,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      pts: r.pts,
      polys: r.polys || null,
      holes: r.holes || null,
      toBook: !!r.toBook,
      col: r.col,
      cx: r.cx !== undefined ? r.cx : r.x + r.w / 2,
      cy: r.cy !== undefined ? r.cy : r.y + r.h / 2,
      sc: r.sc !== undefined ? r.sc : 1,
      rot: r.rot || 0,
      text: r.text || "",
      label: r.label || null,
      bubble: r.bubble || null,
      z: r.z !== undefined ? r.z : r.id,
      placed: true,
    };
    try {
      await uploadSticker(c);
      handled.add(r.id);
      remember();
      done++;
    } catch (e) {
      console.error("올리기 실패", r.id, e);
    }
  }
  await syncFromRemote();
  showHint("스티커 " + done + "개를 공용 저장소로 올렸어요");
}

// ─────────────────────────────────────────────
// 로고 "SIDIker book!" — 화면 위 정중앙, 모든 화면에
//   흰 글씨 + 글자 모양을 따라 투박하게 오려낸 검정 바탕
//   "SIDI"는 한 덩어리, 나머지는 한 글자씩 따로
// ─────────────────────────────────────────────
const LOGO_PIECES = ["SIDI", "k", "e", "r", " ", "b", "o", "o", "k", "!"];
const LOGO_SIZE = 24; // 글자 크기 (화면 px)
const LOGO_GAP = 0.22; // 조각 사이 간격 (글자 크기 × 이 값)
const LOGO_SPACE = 0.55; // 띄어쓰기 간격 (글자 크기 × 이 값)
const LOGO_PAD = 0.26; // 바탕이 글자 밖으로 나오는 정도 (글자 크기 × 이 값)
const LOGO_ROUGH = 0.08; // 윤곽선 투박함 (클수록 각지고 단순)
const LOGO_RES = 3; // 선명하게 크게 만들어 두고 줄여서 그림
let logoLayout = null;
const logoCache = new Map();

function buildLogo() {
  const S = LOGO_SIZE * LOGO_RES;
  const pad = ceil(S * LOGO_PAD) + 4;
  const pieces = [];

  for (const str of LOGO_PIECES) {
    if (str === " ") {
      pieces.push({ space: true, w: S * LOGO_SPACE });
      continue;
    }
    // 1) 글자를 작은 캔버스에 그림
    const cv = document.createElement("canvas");
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.font = "700 " + S + "px Pretendard";
    const m = ctx.measureText(str);
    const tw = ceil(m.width);
    const asc = ceil(m.actualBoundingBoxAscent);
    const desc = ceil(m.actualBoundingBoxDescent);
    cv.width = tw + pad * 2;
    cv.height = asc + desc + pad * 2;
    ctx.font = "700 " + S + "px Pretendard";
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(str, pad, pad + asc);

    // 2) 글자 모양 → 마스크 → 바깥으로 부풀림 → 외곽선
    const w = cv.width,
      h = cv.height;
    const d = ctx.getImageData(0, 0, w, h).data;
    let mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] > 100 ? 1 : 0;
    mask = dilate(mask, w, h, round(S * LOGO_PAD));
    mask = fillHoles(mask, w, h);
    let pts = traceOutline(mask, w, h).map((p) => ({
      x: p.x + 0.5,
      y: p.y + 0.5,
    }));
    pts = simplifyClosed(pts, S * LOGO_ROUGH); // 크게 단순화 → 투박하게
    pts = chaikin(pts); // 모서리만 살짝 눌러줌

    pieces.push({ str, cv, pts, w, h, asc, tw });
  }

  // 3) 한 줄로 배치: 바탕끼리 간격(gap)을 두고, 띄어쓰기는 더 넓게
  const gap = S * LOGO_GAP;
  const maxAsc = max(...pieces.filter((p) => !p.space).map((p) => p.asc));
  const placed = [];
  let x = 0;
  for (const p of pieces) {
    if (p.space) {
      x += p.w;
      continue;
    }
    let minX = Infinity,
      maxX = -Infinity;
    for (const q of p.pts) {
      minX = min(minX, q.x);
      maxX = max(maxX, q.x);
    }
    placed.push({ ...p, offX: x - minX, y: maxAsc - p.asc }); // 글자 바닥선 맞추기
    x += maxX - minX + gap;
  }
  const totalW = ceil(x - gap);
  let totalH = 0;
  for (const p of placed) totalH = max(totalH, p.y + p.h);

  logoLayout = { placed, totalW, totalH: ceil(totalH) };
  logoCache.clear();
}

// 배치해 둔 로고를 원하는 색으로 그림 (색마다 한 번만 만들어 저장)
//   바탕 = 고른 사람 색 (처음엔 검정)
//   글씨 = 흰색, 단 연두·노랑처럼 밝은 바탕이면 검정 (스티커 텍스트와 같은 규칙)
function logoFor(bg) {
  if (!logoLayout) return null;
  if (logoCache.has(bg)) return logoCache.get(bg);
  const out = document.createElement("canvas");
  out.width = logoLayout.totalW;
  out.height = logoLayout.totalH;
  const o = out.getContext("2d");
  const fg = DARK_TEXT_COLORS.includes(bg) ? "#000" : "#fff";
  for (const p of logoLayout.placed) {
    o.fillStyle = bg;
    o.beginPath();
    p.pts.forEach((q, i) =>
      i ? o.lineTo(q.x + p.offX, q.y + p.y) : o.moveTo(q.x + p.offX, q.y + p.y),
    );
    o.closePath();
    o.fill();
    // 글씨: 흰 글자 모양을 원하는 색으로 바꿔서 얹음
    const t = document.createElement("canvas");
    t.width = p.cv.width;
    t.height = p.cv.height;
    const tc = t.getContext("2d");
    tc.drawImage(p.cv, 0, 0);
    tc.globalCompositeOperation = "source-in";
    tc.fillStyle = fg;
    tc.fillRect(0, 0, t.width, t.height);
    o.drawImage(t, p.offX, p.y);
  }
  logoCache.set(bg, out);
  return out;
}

function drawLogo() {
  // 사람을 고르기 전(고르는 화면)엔 검정, 고른 뒤엔 그 사람 색
  const logoImg = logoFor(mode !== "pick" && me ? userColor(me) : "#000000");
  if (!logoImg) return;
  const w = logoImg.width / LOGO_RES;
  const h = logoImg.height / LOGO_RES;
  const cy = BTN.margin + BTN.h / 2; // 오른쪽 위 버튼들과 같은 높이
  const ctx = drawingContext;
  const lx = width / 2 - w / 2,
    ly = cy - h / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // 그림자: 로고 조각 모양 그대로
  const dpr = pixelDensity();
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0," + STICKER_SHADOW + ")";
  ctx.shadowBlur = SHADOW_BLUR * dpr;
  ctx.shadowOffsetX = SHADOW_OFFSET.x * dpr;
  ctx.shadowOffsetY = SHADOW_OFFSET.y * dpr;
  ctx.drawImage(logoImg, lx, ly, w, h);
  ctx.restore();
  // 빛: 로고 조각들 모양 안에만
  shineInPath(
    ctx,
    () => {
      ctx.beginPath();
      for (const p of logoLayout.placed) {
        p.pts.forEach((q, i) => {
          const x = lx + (q.x + p.offX) / LOGO_RES,
            y = ly + (q.y + p.y) / LOGO_RES;
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        });
        ctx.closePath();
      }
    },
    shineProgress(),
    { x: lx, y: ly, w, h },
  );
}

// ─────────────────────────────────────────────
// 날짜 구분: 오늘 만든 스티커 = 보드 / 그 외 = 콜렉트북
// ─────────────────────────────────────────────
function todayKey() {
  return formatLocal(new Date()).slice(0, 10); // "2026-11-23"
}

function dayKeyOf(c) {
  return (c.createdLocal || formatLocal(new Date(c.id))).slice(0, 10);
}

// 콜렉트북: 지금까지 만든 스티커 전부 (오늘 것 포함)
function isInBook(c) {
  return true; // 모든 스티커는 만들자마자 콜렉트북에도 들어감
}

// 보드에 있는 스티커: 오늘 만든 것 (예전에 "콜렉트북으로" 보낸 것은 빼고)
function isOnBoard(c) {
  return !c.toBook && dayKeyOf(c) === todayKey();
}

function boardStickers() {
  return captures.filter(isOnBoard);
}

// 지금 보고 있는 콜렉트북의 스티커 — 오래된 것 → 최근 것 (맨 아래가 가장 최근)
// bookOwner: "all" = 모두의 콜렉트북, 아니면 그 사람 id
function bookStickers() {
  return captures
    .filter(
      (c) => isInBook(c) && (bookOwner === "all" || c.owner === bookOwner),
    )
    .sort((a, b) => a.id - b.id);
}

function moveToBook(c) {
  if (activeCap === c) {
    activeCap = null;
    grabbing = false;
  }
  c.toBook = true;
  saveCapture(c);
  showHint("콜렉트북으로 옮겼어요");
}

// "2026-11-23" → "2026년 11월 23일"
function koreanDate(key) {
  const [y, m, d] = key.split("-");
  return y + "년 " + m + "월 " + d + "일";
}

// ─────────────────────────────────────────────
// 콜렉트북
// ─────────────────────────────────────────────
// 칸 배치 비율 (보내준 그리드 기준: 칸 279 · 간격 70 · 칸 높이 345)
const BOOK_PAPER_PAD = 0.1; // 칸 종이 안쪽 여백 (종이 너비 비율)
const BOOK_DATE_SIZE = 0.055; // 칸 종이 날짜 글자 크기 (종이 너비 비율)

function bookLayout() {
  const marginX = width * 0.07;
  const inner = width - marginX * 2;
  const unit = inner / (5 * 279 + 4 * 70);
  // 칸마다 흰 종이를 한 장씩 깔고, 스티커는 종이 안쪽 여백(BOOK_PAPER_PAD)만큼 들어가서 놓임
  const cellW = 279 * unit;
  const cellH = 345 * unit;
  return {
    marginX,
    cellW,
    cellH,
    gapX: 70 * unit,
    gapY: 70 * unit, // 종이끼리 위아래 간격 (가로 간격과 같게)
    top: BTN.margin + BTN.h + 96, // 탭 + 제목 아래부터
    bottom: 80,
  };
}

function bookMaxScroll() {
  const L = bookLayout();
  const rows = ceil(bookStickers().length / 5);
  const contentH =
    L.top + rows * L.cellH + max(0, rows - 1) * L.gapY + L.bottom;
  return max(0, contentH - height);
}

function bookCellRect(i) {
  const L = bookLayout();
  const col = i % 5;
  const row = floor(i / 5);
  return {
    x: L.marginX + col * (L.cellW + L.gapX),
    y: L.top + row * (L.cellH + L.gapY) - bookScroll,
    w: L.cellW,
    h: L.cellH,
  };
}

function bookIndexAt(mx, my) {
  const n = bookStickers().length;
  for (let i = 0; i < n; i++) {
    const r = bookCellRect(i);
    if (mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h) return i;
  }
  return -1;
}

// 스티커(테두리 포함, 텍스트 제외)를 사각형 안에 비율 유지해서 맞춰 그리기
//   그림자·테두리·사진은 크기별로 한 번만 그려 두고(스프라이트) 매 프레임엔 붙이기만 함
//   → 콜렉트북·찾아보기에서 스티커가 많아도 스크롤이 버벅이지 않게
function drawStickerFit(c, rx, ry, rw, rh) {
  const pad = BORDER_WEIGHT; // 테두리(사진 바깥으로 나옴)가 칸 밖으로 안 나가게
  const f = min((rw - pad * 2) / c.w, (rh - pad * 2) / c.h);
  const dw = c.w * f;
  const dh = c.h * f;
  const dx = rx + (rw - dw) / 2;
  const dy = ry + (rh - dh) / 2;
  const sp = stickerSprite(c, f);
  if (sp) drawingContext.drawImage(sp.cv, dx - sp.m, dy - sp.m, sp.W, sp.H);
  // 화면을 흐르는 빛 (지나가는 동안만)
  const p = shineProgress();
  if (p !== null) {
    push();
    translate(dx, dy);
    scale(f);
    translate(-c.x, -c.y);
    drawShine(drawingContext, c, p);
    pop();
  }
  return { x: dx, y: dy, w: dw, h: dh };
}

const spriteCache = new Map();
// 사파리는 캔버스 메모리 한도가 있어서, 버릴 땐 크기를 0으로 만들어 바로 돌려줌
function freeCanvases(cache) {
  for (const sp of cache.values()) {
    sp.cv.width = 0;
    sp.cv.height = 0;
  }
  cache.clear();
}
function stickerSprite(c, f) {
  const src = c.img && (c.img.canvas || c.img.elt);
  if (!src) return null;
  const dpr = pixelDensity();
  const key = c.id + "|" + f.toFixed(4) + "|" + dpr;
  let sp = spriteCache.get(key);
  if (sp) return sp;
  const m = ceil(
    BORDER_WEIGHT + SHADOW_BLUR * 2 + max(SHADOW_OFFSET.x, SHADOW_OFFSET.y) + 4,
  ); // 그림자 들어갈 여백
  const W = c.w * f + m * 2,
    H = c.h * f + m * 2;
  const cv = document.createElement("canvas");
  cv.width = ceil(W * dpr);
  cv.height = ceil(H * dpr);
  const ctx = cv.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.translate(m, m);
  ctx.scale(f, f);
  ctx.translate(-c.x, -c.y);
  const path = () => {
    ctx.beginPath();
    for (const poly of outlinesOf(c)) {
      poly.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
    }
  };
  const bw = (BORDER_WEIGHT * 2) / f;
  // 그림자 (보드 스티커와 같게, 테두리 포함한 모양)
  stickerShadow(
    ctx,
    path,
    c.col,
    SHADOW_BLUR * dpr,
    SHADOW_OFFSET.x * dpr,
    SHADOW_OFFSET.y * dpr,
    STICKER_SHADOW,
    bw,
  );
  // 테두리 먼저(두 배 두께) → 사진을 덮어서 테두리가 바깥쪽에만 보이게
  path();
  ctx.strokeStyle = c.col;
  ctx.lineWidth = bw;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, c.x, c.y, c.w, c.h);
  sp = { cv, m, W, H };
  if (spriteCache.size > 120) freeCanvases(spriteCache);
  spriteCache.set(key, sp);
  return sp;
}

function drawBook() {
  background(255);
  drawBookTitle();
  const list = bookStickers();
  const maxS = bookMaxScroll();
  bookScrollTarget = constrain(bookScrollTarget, 0, maxS);
  bookScroll = lerp(bookScroll, bookScrollTarget, BOOK_SCROLL_EASE);
  if (abs(bookScroll - bookScrollTarget) < 0.5) bookScroll = bookScrollTarget;
  bookScroll = constrain(bookScroll, 0, maxS);

  dragTargets = []; // 이번 프레임에 그린 스티커 위치 (끌어다 놓기용)
  for (let i = 0; i < list.length; i++) {
    const r = bookCellRect(i);
    if (r.y + r.h < 0 || r.y > height) continue; // 화면 밖은 건너뜀
    drawPaper(r.x, r.y, r.w, r.h); // 칸마다 종이 한 장
    const p = r.w * BOOK_PAPER_PAD;
    // 종이 아래 가운데: 만든 날짜 (몇월 며칠) — 스티커는 그 위 남은 자리에
    const ds = max(10, r.w * BOOK_DATE_SIZE),
      dh = ds * 2;
    drawDateBox(
      monthDayLabel(dayKeyOf(list[i])),
      r.x + r.w / 2,
      r.y + r.h - p,
      ds,
      dh,
      false,
    ); // 그림자 없음
    const drawn = drawStickerFit(
      list[i],
      r.x + p,
      r.y + p,
      r.w - p * 2,
      r.h - p * 2 - dh - p * 0.6,
    );
    if (!detail) dragTargets.push({ c: list[i], rect: drawn });
  }

  if (list.length === 0) {
    noStroke();
    fill(160);
    textFont("sans-serif");
    textSize(16);
    textAlign(CENTER, CENTER);
    text(
      bookOwner === "all"
        ? "아직 콜렉트북에 스티커가 없어요"
        : userOf(bookOwner).name + "의 콜렉트북이 비어 있어요",
      width / 2,
      height / 2,
    );
  }

  if (detail) drawDetail(detail);
  else drawOwnerSwitch(); // 오른쪽 위 콜렉트북 주인 고르기 (스티커 위에 겹쳐 보이게 마지막에)
}

// 텍스트가 틀어지는 각도: 스티커마다 정해진 값 (매번 같은 각도), 1.5° ~ 4° 왼쪽 또는 오른쪽
const CAPTION_TILT_MIN = 1.5,
  CAPTION_TILT_MAX = 4; // 도(°)
function captionTilt(c) {
  const r = Math.abs(Math.sin((c.id % 100000) * 12.9898) * 43758.5453) % 1;
  const sign = Math.floor(r * 1000) % 2 ? 1 : -1;
  return (
    (sign *
      ((CAPTION_TILT_MIN + r * (CAPTION_TILT_MAX - CAPTION_TILT_MIN)) *
        Math.PI)) /
    180
  );
}

// 크게 보기: 왼쪽 큰 영역에 스티커, 오른쪽 위에 날짜, 그 아래 텍스트
function drawDetail(c) {
  if (DETAIL_VEIL > 0) {
    noStroke();
    fill(255, DETAIL_VEIL);
    rect(0, 0, width, height);
  }

  // 보내준 배치 비율 (검은 영역: 가로 18.3%~56.8%, 세로 7%~90.3%)
  // 위쪽은 로고·버튼 줄 아래부터 (큰 스티커가 로고와 겹치지 않게)
  const top = max(height * 0.07, BTN.margin + BTN.h + DETAIL_TOP_GAP);
  const area = {
    x: width * 0.183,
    y: top,
    w: width * (0.568 - 0.183),
    h: height * 0.903 - top,
  };
  const drawn = drawStickerFit(c, area.x, area.y, area.w, area.h);
  dragTargets = [{ c, rect: drawn }]; // 크게 보기 중엔 이 스티커만 끌 수 있음

  const gap = width * 0.017;
  const infoX = drawn.x + drawn.w + gap;
  // 날짜 + 텍스트 묶음 높이
  const dateH0 = PAPER_DATE_H;
  let blockH = dateH0;
  if (c.text) {
    const m0 = measureCaption(c.text, 1);
    const a0 = captionTilt(c);
    blockH += height * 0.022 + m0.w * abs(sin(a0)) + m0.h * abs(cos(a0));
  }
  // 세로로 길쭉한 스티커는 묶음을 스티커 세로 가운데쯤에 (위쪽 끝에 붙어 보이지 않게)
  const infoY =
    drawn.h > drawn.w ? drawn.y + max(0, (drawn.h - blockH) / 2) : drawn.y;

  // 날짜 (빨간 영역: 가로 15%, 세로 8.6%)
  const dateH = PAPER_DATE_H; // 보드 날짜와 같은 크기
  drawDateTag(infoX, infoY, koreanDate(dayKeyOf(c)), PAPER_DATE_SIZE, dateH);

  // 텍스트 (초록 영역) — 보드에 붙었을 때와 같은 박스
  let nextY = infoY + dateH + height * 0.022;
  if (c.text) {
    // 텍스트도 스티커처럼: 그림자 + 빛, 스티커마다 정해진 만큼 살짝 틀어짐
    const m = measureCaption(c.text, 1);
    const a = captionTilt(c);
    // 돌린 뒤 차지하는 사각형 크기 → 날짜와 겹치지 않게 그 아래에 놓음
    const bw = m.w * abs(cos(a)) + m.h * abs(sin(a));
    const bh = m.w * abs(sin(a)) + m.h * abs(cos(a));
    const ctx = drawingContext;
    push();
    translate(infoX + bw / 2, nextY + bh / 2);
    rotate(a);
    uiShadow(
      ctx,
      () => {
        ctx.beginPath();
        ctx.rect(-m.w / 2, -m.h / 2, m.w, m.h);
      },
      c.col,
      0.01,
    );
    drawCaptionBox(m, c.col, -m.w / 2, -m.h / 2, 1); // 빛(광)은 박스 안에서 같이 그려짐
    pop();
    nextY += bh + height * 0.022;
  }

  // 삭제 버튼: 내 콜렉트북에서 내 스티커일 때만 (모두의 콜렉트북은 보기 전용)
  detailDeleteRect = null;
  if (bookOwner !== "all" && canEdit(c)) {
    // 날짜 바로 오른쪽에 고정 (날짜 띠와 같은 높이)
    textFont("Pretendard");
    textStyle(BOLD);
    textSize(PAPER_DATE_SIZE);
    const dateW =
      textWidth(koreanDate(dayKeyOf(c))) + PAPER_DATE_SIZE * 0.8 * 2;
    detailDeleteRect = { x: infoX + dateW + 10, y: infoY, w: 64, h: dateH };
    const hover = overRect(detailDeleteRect);
    stroke(c.col);
    strokeWeight(2);
    fill(hover ? color(c.col) : 255);
    rect(
      detailDeleteRect.x,
      detailDeleteRect.y,
      detailDeleteRect.w,
      detailDeleteRect.h,
      8,
    );
    noStroke();
    fill(hover ? textColorFor(c.col) : 0);
    textFont("sans-serif");
    textStyle(NORMAL);
    textSize(15);
    textAlign(CENTER, CENTER);
    text(
      "삭제",
      detailDeleteRect.x + detailDeleteRect.w / 2,
      detailDeleteRect.y + detailDeleteRect.h / 2,
    );
  }
}

// p5의 휠 처리는 쓰지 않음 (사파리에서 값이 안 들어오는 경우가 있어서) — 아래 scrollByWheel이 처리
function mouseWheel(e) {
  wheelDiag.p5n++;
  if ((mode === "book" && !detail) || (mode === "settings" && settingsPanel))
    return false;
}

// 휠·트랙패드 스크롤 (브라우저가 주는 deltaY를 바로 씀)
function scrollByWheel(e) {
  // 트랙패드(작은 값)·마우스 휠(줄 단위) 모두 같은 느낌으로
  const raw = Number(e.deltaY) || 0;
  const dy =
    e.deltaMode === 1 ? raw * 32 : e.deltaMode === 2 ? raw * height : raw;
  wheelDiag.applied = "skip";
  if (mode === "settings" && settingsPanel) {
    settingsScroll = constrain(settingsScroll + dy, 0, docMaxScroll); // 사용 방법 · 확장 프로그램 글 스크롤
    wheelDiag.applied = "settings";
    return;
  }
  if (mode !== "book" || detail || finderOpen) {
    wheelDiag.applied =
      "skip:" +
      mode +
      (detail ? " detail" : "") +
      (finderOpen ? " finder" : "");
    return;
  }
  bookScrollTarget = constrain(bookScrollTarget + dy, 0, bookMaxScroll());
  wheelDiag.applied = "book " + round(bookScrollTarget);
}

// 검은 박스 + 흰 글씨 "0000년 00월 00일"
function drawDateTag(x, y, label, size = 15, h = 34, minW = 0) {
  textFont("Pretendard");
  textStyle(BOLD);
  textSize(size);
  const padX = size * 0.8;
  const w = max(minW, textWidth(label) + padX * 2);
  noStroke();
  fill(0);
  rect(x, y, w, h);
  fill(255);
  textAlign(LEFT, BASELINE);
  drawingContext.font = "700 " + size + "px Pretendard";
  text(label, x + padX, glyphBaseline(drawingContext, label, y, h)); // 위아래 여백 똑같이
  textStyle(NORMAL);
}

// 한글 입력 상태에서도 되도록 keyCode 사용
function keyPressed() {
  if (textInput) return; // 텍스트 입력 중엔 단축키 끔
  if (mode === "pick") {
    pinKey(); // 비밀번호 입력
    return;
  }
  if (keyCode === 85) {
    // U: 사람 다시 고르기
    setMode("pick");
    return;
  }
  if (keyCode === ESCAPE && finderOpen) {
    if (finderCountdown !== null)
      finderCountdown = null; // 카운트다운 취소
    else closeFinder(); // 찾아보기 닫기 → 홈(웹캠)
    return;
  }
  if (finderOpen) {
    // Enter: 3초 뒤 찍어서 최종 결과 / 찍은 뒤 다시 Enter: 실시간으로 돌아가서 다시 3초
    if ((keyCode === ENTER || keyCode === RETURN) && finderCountdown === null)
      startFinderCountdown();
    return; // 찾아보기 중엔 다른 단축키 끔
  }
  if (keyCode === ENTER || keyCode === RETURN) {
    if (mode === "home") startCountdown();
  }
  if (keyCode === ESCAPE && countdownStart !== null) {
    countdownStart = null; // 카운트다운 취소
    previewPolys = [];
    return;
  }
  if (keyCode === ESCAPE && detail) {
    detail = null;
    return;
  }
  if (keyCode === 83 && captures.length > 0) {
    captures[captures.length - 1].img.save("lasso_" + Date.now(), "png");
  }
  if (keyCode === 67) {
    if (millis() - clearPressedAt < 2000) {
      // 공유 중이라 내 스티커만 지움
      for (const c of captures.filter(canEdit)) deleteStored(c);
      captures = captures.filter((c) => !canEdit(c));
      activeCap = null;
      grabbing = false;
      menu = null;
      detail = null;
      showHint("내 스티커를 모두 지웠어요");
      clearPressedAt = -9999;
    } else {
      clearPressedAt = millis();
      showHint("C를 한 번 더 누르면 내 스티커가 모두 지워져요");
    }
  }
  if (keyCode === 68) debug = !debug;
  if (keyCode === 66) setMode("board");
  if (keyCode === 75) setMode("book");

  if (keyCode === 80) {
    preview = !preview; // P: 미리보기 켜기/끄기
    previewPolys = [];
  }
}

// ─────────────────────────────────────────────
// 저장 (IndexedDB) — 새로고침해도 캡처가 남도록
// ─────────────────────────────────────────────
const DB_NAME = "hand-lasso";
const STORE = "captures";
let clearPressedAt = -9999;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () =>
      req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbRun(modeRW, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, modeRW);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result && result.result);
    tx.onerror = () => reject(tx.error);
  });
}

const dbPut = (rec) => dbRun("readwrite", (st) => st.put(rec));
const dbGetAll = () => dbRun("readonly", (st) => st.getAll());
const dbClear = () => dbRun("readwrite", (st) => st.clear());
const dbDelete = (id) => dbRun("readwrite", (st) => st.delete(id));

function localSave(c) {
  const rec = {
    id: c.id,
    createdAt: c.createdAt,
    createdLocal: c.createdLocal,
    data: c.data,
    x: c.x,
    y: c.y,
    w: c.w,
    h: c.h,
    pts: c.pts,
    polys: c.polys || null,
    holes: c.holes || null,
    toBook: !!c.toBook,
    col: c.col,
    cx: c.cx,
    cy: c.cy,
    sc: c.sc,
    rot: c.rot || 0,
    text: c.text || "",
    label: c.label || null,
    bubble: c.bubble || null, // 말풍선 위치
    owner: c.owner,
    z: c.z !== undefined ? c.z : c.id,
  };
  dbPut(rec).catch((e) => {
    console.error(e);
    showHint("저장에 실패했어요");
  });
}

function localLoad() {
  dbGetAll()
    .then((recs) => {
      for (const r of recs || []) {
        loadImage(r.data, (img) => {
          // 날짜가 없는 예전 캡처는 id(만든 시각 숫자)로 채움
          const made = new Date(r.id);
          captures.push({
            id: r.id,
            createdAt: r.createdAt || made.toISOString(),
            createdLocal: r.createdLocal || formatLocal(made),
            img,
            data: r.data,
            x: r.x,
            y: r.y,
            w: r.w,
            h: r.h,
            pts: r.pts,
            polys: r.polys || null,
            holes: r.holes || null,
            toBook: !!r.toBook,
            col: r.col,
            // 예전에 저장된 캡처는 원래 자리, 원래 크기로
            cx: r.cx !== undefined ? r.cx : r.x + r.w / 2,
            cy: r.cy !== undefined ? r.cy : r.y + r.h / 2,
            sc: r.sc !== undefined ? r.sc : 1,
            rot: r.rot || 0,
            owner: r.owner || ownerFromColor(r.col),
            text: r.text || "",
            label: r.label || null,
            bubble: r.bubble || null,
            z: r.z !== undefined ? r.z : r.id,
            placed: true,
          });
          captures.sort((a, b) => a.z - b.z); // 쌓인 순서대로
          // 예전 캡처는 날짜를 채워서 다시 저장
          if (!r.createdAt) localSave(captures.find((c) => c.id === r.id));
        });
      }
    })
    .catch(console.error);
}

// 2026-11-22 23:45:12 형식
function formatLocal(d) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    "-" +
    p(d.getMonth() + 1) +
    "-" +
    p(d.getDate()) +
    " " +
    p(d.getHours()) +
    ":" +
    p(d.getMinutes()) +
    ":" +
    p(d.getSeconds())
  );
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}

// ─────────────────────────────────────────────
// 찾아보기 — 지금 내 표정·손동작과 비슷한 스티커 찾기
//   오른쪽 아래 "찾아보기" 버튼 → 보드 종이 자리를 반으로 나눠
//   왼쪽: 웹캠 / 오른쪽: 비슷한 스티커 (가장 비슷한 것부터)
//   MediaPipe FaceLandmarker(표정 수치 52개) + HandLandmarker(손 21점)
//   스티커마다 표정·손동작 값을 한 번 읽어서 이 브라우저에 저장해 둠
// ─────────────────────────────────────────────
const FACE_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const HAND_MODEL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const FINDER_GAP = 24; // 웹캠과 결과 종이 사이 간격 (px)
const FINDER_COLS = 3; // 결과 칸 (가로)
const FINDER_ROWS = 2; // 결과 칸 (세로)
const FINDER_EVERY = 150; // 웹캠 표정 읽는 간격 (ms)
const FINDER_MOTION = 0.8; // 손동작 비중 (0이면 표정만, 클수록 손동작을 더 봄)
const FINDER_HEAD = 1.0; // 고개 기울기·방향 비중
const FINDER_SMOOTH = 0.35; // 순위가 덜 흔들리게 점수를 부드럽게 (작을수록 천천히 바뀜)
const FEAT_VER = 3; // 3: 손 모델 오류 때 비어 있는 값으로 저장된 것들을 버리고 다시 읽기 // 값 읽는 방식이 바뀌면 올려서 다시 읽게
const FEAT_KEY = "sidiker_feat_v" + FEAT_VER;

let finderOpen = false;
let faceLM = null,
  handLM = null;
let finderLoading = false,
  finderError = false;
let finderErrMsg = ""; // 무엇 때문에 안 되는지 (찾아보기 칸에 보여줌)
let liveFeat = null; // 지금 웹캠 표정·손동작
let lastLiveAt = -9999;
let finderScores = new Map(); // 스티커 id → 부드럽게 만든 점수 (작을수록 비슷)
let finderCanvas = null;
let finderCountdown = null; // Enter 누른 시각 (3초 뒤 찰칵)
let finderShot = null; // 찍힌 순간 { frame: 캔버스, ranked: [스티커들] } — 있으면 결과 고정
let featCache = {};
try {
  for (let v = 1; v < FEAT_VER; v++)
    localStorage.removeItem("sidiker_feat_v" + v); // 예전 방식 값 지우기
  featCache = JSON.parse(localStorage.getItem(FEAT_KEY) || "{}");
} catch (e) {
  featCache = {};
}
let featSaveTimer = null;

// 찾아보기도 보드·콜렉트북·설정처럼 하나의 화면
//   다른 화면에서 누르면 찾아보기로, 찾아보기에서 다시 누르면(또는 닫으면) 홈(웹캠)으로
function toggleFinder() {
  setMode("finder");
}

function closeFinder() {
  setMode("home");
}

// 찾아보기 화면에 들어갈 때 처음 상태로
function resetFinder() {
  finderCountdown = null;
  finderShot = null;
  liveHistory = [];
  finderScores = new Map();
  loadFinderModels();
}

async function loadFinderModels() {
  if (faceLM || finderLoading) return;
  if (!mpLib || !mpVision) {
    // 오려내기 모델과 같은 라이브러리를 쓰니, 그쪽이 준비될 때까지 기다림
    if (segError) {
      finderError = true;
      return;
    }
    setTimeout(loadFinderModels, 400);
    return;
  }
  finderLoading = true;
  try {
    // 얼굴·손 모델을 같이 받고, 둘 다 준비된 다음에야 쓰기 시작
    //   (전에는 얼굴 모델만 먼저 준비되면 손 모델이 아직 없는 채로 읽으려다 오류가 났음)
    const [face, hand] = await Promise.all([
      mpCreate(mpLib.FaceLandmarker, {
        baseOptions: { modelAssetPath: FACE_MODEL },
        runningMode: "IMAGE",
        numFaces: 4,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true, // 고개 방향을 정확하게
      }),
      mpCreate(mpLib.HandLandmarker, {
        baseOptions: { modelAssetPath: HAND_MODEL },
        runningMode: "IMAGE",
        numHands: 4,
      }),
    ]);
    handLM = hand;
    faceLM = face; // faceLM이 생기는 순간 = 둘 다 준비 완료
  } catch (e) {
    console.error("찾아보기 모델을 불러오지 못했어요", e);
    finderError = true;
    finderErrMsg = String((e && e.message) || e).slice(0, 60);
    faceLM = handLM = null;
  }
  finderLoading = false;
}

// 표정 특징: 52개 수치를 그대로 쓰지 않고, 의미 있는 것만 골라 묶음
//   [이름, 가중치, 계산]  (L/R 짝은 평균 → 잡음이 줄고, 차이는 윙크·한쪽 미소로 따로)
const EXPR_FEATURES = [
  ["웃음", 2.2, (m) => avg(m.mouthSmileLeft, m.mouthSmileRight)],
  ["한쪽 웃음", 1.0, (m) => m.mouthSmileLeft - m.mouthSmileRight],
  ["입 벌림", 2.0, (m) => m.jawOpen],
  ["입 내밂", 1.6, (m) => m.mouthPucker],
  ["입 동그랗게", 1.4, (m) => m.mouthFunnel],
  ["입꼬리 내림", 1.3, (m) => avg(m.mouthFrownLeft, m.mouthFrownRight)],
  ["입 옆으로", 1.0, (m) => m.mouthLeft - m.mouthRight],
  ["입 다묾", 1.0, (m) => avg(m.mouthPressLeft, m.mouthPressRight)],
  ["입술 말기", 1.0, (m) => avg(m.mouthRollLower, m.mouthRollUpper)],
  ["입 으쓱", 0.8, (m) => avg(m.mouthShrugLower, m.mouthShrugUpper)],
  ["입 양옆 당김", 1.0, (m) => avg(m.mouthStretchLeft, m.mouthStretchRight)],
  ["윗입술 올림", 0.8, (m) => avg(m.mouthUpperUpLeft, m.mouthUpperUpRight)],
  [
    "아랫입술 내림",
    0.8,
    (m) => avg(m.mouthLowerDownLeft, m.mouthLowerDownRight),
  ],
  ["눈 감음", 1.6, (m) => avg(m.eyeBlinkLeft, m.eyeBlinkRight)],
  ["윙크", 1.6, (m) => m.eyeBlinkLeft - m.eyeBlinkRight],
  ["눈 찡그림", 1.0, (m) => avg(m.eyeSquintLeft, m.eyeSquintRight)],
  ["눈 크게", 1.3, (m) => avg(m.eyeWideLeft, m.eyeWideRight)],
  ["위 보기", 0.7, (m) => avg(m.eyeLookUpLeft, m.eyeLookUpRight)],
  ["아래 보기", 0.7, (m) => avg(m.eyeLookDownLeft, m.eyeLookDownRight)],
  ["미간 찌푸림", 1.3, (m) => avg(m.browDownLeft, m.browDownRight)],
  ["눈썹 안쪽 올림", 1.3, (m) => m.browInnerUp],
  ["눈썹 바깥 올림", 1.0, (m) => avg(m.browOuterUpLeft, m.browOuterUpRight)],
  ["볼 부풀림", 1.6, (m) => m.cheekPuff],
  ["볼 올림", 0.8, (m) => avg(m.cheekSquintLeft, m.cheekSquintRight)],
  ["코 찡그림", 1.0, (m) => avg(m.noseSneerLeft, m.noseSneerRight)],
  ["턱 옆으로", 0.7, (m) => m.jawLeft - m.jawRight],
];
const HEAD_WEIGHT = 2.0; // 고개 방향 (라디안 차이에 곱함)
const HAND_NEAR = 3; // 얼굴에서 얼굴 너비 × 이 값 안에 있는 손만 손동작으로 봄 (스티커에 보이는 손)

function avg(a, b) {
  return ((a || 0) + (b || 0)) / 2;
}

// 회전 행렬 → 고개 방향 (끄덕임·도리도리·갸웃)
function headAngles(mat) {
  if (!mat || !mat.data) return null;
  const m = mat.data; // 4×4, 열 우선
  const R = (i, j) => m[j * 4 + i];
  return {
    pitch: Math.atan2(R(2, 1), R(2, 2)),
    yaw: Math.asin(Math.max(-1, Math.min(1, -R(2, 0)))),
    roll: Math.atan2(R(1, 0), R(0, 0)),
  };
}

// 사진(캔버스)에서 표정·손동작 값 읽기
function readFeatures(cv) {
  const W = cv.width,
    H = cv.height;
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const fr = faceLM.detect(cv);
  const faces = (fr.faceLandmarks || []).map((lm, i) => {
    let x0 = 1e9,
      x1 = -1e9,
      y0 = 1e9,
      y1 = -1e9;
    for (const p of lm) {
      x0 = Math.min(x0, p.x * W);
      x1 = Math.max(x1, p.x * W);
      y0 = Math.min(y0, p.y * H);
      y1 = Math.max(y1, p.y * H);
    }
    const fw = Math.max(1, x1 - x0);
    const m = {};
    const cats =
      (fr.faceBlendshapes &&
        fr.faceBlendshapes[i] &&
        fr.faceBlendshapes[i].categories) ||
      [];
    for (const c of cats) m[c.categoryName] = c.score;
    const head = headAngles(
      fr.facialTransformationMatrixes && fr.facialTransformationMatrixes[i],
    );
    const a = lm[33],
      b = lm[263];
    return {
      ex: EXPR_FEATURES.map(([, , f]) => r3(f(m))),
      roll: r3(head ? head.roll : Math.atan2((b.y - a.y) * H, (b.x - a.x) * W)),
      yaw: r3(head ? head.yaw : 0),
      pitch: r3(head ? head.pitch : 0),
      cx: (x0 + x1) / 2,
      cy: (y0 + y1) / 2,
      fw,
    };
  });
  // 가장 큰 얼굴이 먼저 (웹캠에선 이 얼굴로 비교)
  faces.sort((p, q) => q.fw - p.fw);
  const hr = handLM ? handLM.detect(cv) : { landmarks: [] };
  const hands = [];
  for (const lm of hr.landmarks || []) {
    const P = (k) => ({ x: lm[k].x * W, y: lm[k].y * H });
    const d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
    const w = P(0);
    const c = { x: (w.x + P(9).x) / 2, y: (w.y + P(9).y) / 2 };
    let ref = null,
      best = 1e9;
    for (const f of faces) {
      const dd = Math.hypot(c.x - f.cx, c.y - f.cy);
      if (dd < best) {
        best = dd;
        ref = f;
      }
    }
    // 얼굴에서 너무 먼 손(책상 위 손 등)은 빼기 — 스티커엔 보통 얼굴 주변 손만 담김
    if (ref && best > ref.fw * HAND_NEAR) continue;
    if (!ref) ref = { cx: W / 2, cy: H / 2, fw: Math.min(W, H) / 3 };
    // 손가락마다 펴진 정도 (손끝-손목 / 손가락 뿌리-손목), 0~1 로 맞춤
    const ext = [
      [4, 2],
      [8, 5],
      [12, 9],
      [16, 13],
      [20, 17],
    ].map(([t, mcp]) => {
      const r = d(P(t), w) / Math.max(1, d(P(mcp), w));
      return r3(Math.max(0, Math.min(1, (r - 1) / 1.2)));
    });
    hands.push({
      ext,
      rx: r3((c.x - ref.cx) / ref.fw),
      ry: r3((c.y - ref.cy) / ref.fw),
      ang: r3(Math.atan2(P(9).y - w.y, P(9).x - w.x)),
    });
  }
  return {
    faces: faces.map((f) => ({
      ex: f.ex,
      roll: f.roll,
      yaw: f.yaw,
      pitch: f.pitch,
    })),
    hands,
  };
}

function angDiff(a, b) {
  let d = Math.abs(a - b) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}

// 표정 특징마다 "스티커들 사이에서 얼마나 달라지는지" (표준편차)
//   잘 안 변하는 특징은 작은 차이도 의미 있게, 늘 크게 변하는 특징은 덜 예민하게
let exprScale = null,
  exprScaleN = -1;
function exprScales() {
  const faces = [];
  for (const k in featCache)
    for (const f of featCache[k].faces || []) if (f.ex) faces.push(f.ex);
  if (exprScale && faces.length === exprScaleN) return exprScale;
  exprScaleN = faces.length;
  exprScale = EXPR_FEATURES.map((_, i) => {
    if (faces.length < 5) return 0.15;
    const mean = faces.reduce((s, e) => s + e[i], 0) / faces.length;
    const sd = Math.sqrt(
      faces.reduce((s, e) => s + (e[i] - mean) ** 2, 0) / faces.length,
    );
    return Math.max(0.08, sd); // 너무 작으면 잡음까지 커지니 바닥값
  });
  return exprScale;
}

function faceDist(a, b) {
  const sc = exprScales();
  let s = 0,
    wsum = 0;
  EXPR_FEATURES.forEach(([, w], i) => {
    const d = (a.ex[i] - b.ex[i]) / sc[i];
    s += w * d * d;
    wsum += w;
  });
  const expr = Math.sqrt(s / wsum); // 특징 하나당 평균 차이 (표준편차 단위)
  const head =
    angDiff(a.roll, b.roll) +
    Math.abs(a.yaw - b.yaw) +
    Math.abs(a.pitch - b.pitch);
  return expr + FINDER_HEAD * HEAD_WEIGHT * head;
}

function handDist(a, b) {
  let s = 0;
  for (let k = 0; k < 5; k++) s += Math.abs(a.ext[k] - b.ext[k]);
  return (
    s / 2.5 +
    Math.hypot(a.rx - b.rx, a.ry - b.ry) * 0.6 +
    angDiff(a.ang, b.ang) * 0.4
  );
}

// 두 사진의 손동작 차이: 손끼리 가장 비슷한 짝을 짓고, 짝 없는 손은 벌점
function handsDist(A, B) {
  const pairs = [];
  A.forEach((a, i) =>
    B.forEach((b, j) => pairs.push({ i, j, d: handDist(a, b) })),
  );
  pairs.sort((p, q) => p.d - q.d);
  const ui = new Set(),
    uj = new Set();
  let s = 0;
  for (const p of pairs) {
    if (ui.has(p.i) || uj.has(p.j)) continue;
    ui.add(p.i);
    uj.add(p.j);
    s += Math.min(p.d, 1.5);
  }
  s += (A.length - ui.size + B.length - uj.size) * 1.0;
  return s;
}

// 지금 표정·손동작(live)과 스티커(f)의 차이 (작을수록 비슷)
function featDist(live, f) {
  let s = 0;
  if (live.faces.length) {
    if (!f.faces.length)
      s += 4; // 스티커에 얼굴이 안 잡힘 → 뒤로
    else s += Math.min(...f.faces.map((g) => faceDist(live.faces[0], g)));
  }
  s += FINDER_MOTION * handsDist(live.hands, f.hands);
  return s;
}

// 웹캠 값을 최근 몇 번 평균 (한 프레임 잡음 줄이기)
let liveHistory = [];
function averagedLive(feat) {
  liveHistory.push(feat);
  if (liveHistory.length > 4) liveHistory.shift();
  const withFace = liveHistory.filter((f) => f.faces.length);
  if (!feat.faces.length || withFace.length < 2) return feat;
  const n = withFace.length;
  const mean = (get) => withFace.reduce((s, f) => s + get(f.faces[0]), 0) / n;
  const face = {
    ex: EXPR_FEATURES.map((_, i) => mean((f) => f.ex[i])),
    roll: mean((f) => f.roll),
    yaw: mean((f) => f.yaw),
    pitch: mean((f) => f.pitch),
  };
  return { faces: [face], hands: feat.hands };
}

// 스티커 사진 → 흰 바탕 + 여백을 둔 캔버스 (작은 스티커는 키워서 읽기 쉽게)
function stickerCanvas(c) {
  const src = c.img && (c.img.canvas || c.img.elt);
  if (!src || !c.img.width) return null;
  const k = Math.max(1, 720 / Math.max(c.img.width, c.img.height));
  const w = Math.round(c.img.width * k),
    h = Math.round(c.img.height * k);
  const m = Math.round(Math.max(w, h) * 0.15);
  const cv = document.createElement("canvas");
  cv.width = w + m * 2;
  cv.height = h + m * 2;
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(src, m, m, w, h);
  return cv;
}

function saveFeatCacheSoon() {
  clearTimeout(featSaveTimer);
  featSaveTimer = setTimeout(() => {
    try {
      localStorage.setItem(FEAT_KEY, JSON.stringify(featCache));
    } catch (e) {
      console.warn("표정 값 저장 실패", e);
    }
  }, 1000);
}

function finderPool() {
  return captures.filter((c) => c.img && c.img.width);
}

// 한 프레임에 스티커 하나씩만 읽음 (화면이 안 멈추게)
const featFailed = new Set(); // 이번에 읽다 실패한 스티커 (같은 걸 매 프레임 다시 시도하지 않게)

function analyzeNextSticker() {
  const c = finderPool().find((x) => !featCache[x.id] && !featFailed.has(x.id));
  if (c) analyzeSticker(c);
}

function analyzeSticker(c) {
  const cv = stickerCanvas(c);
  if (!cv) return;
  try {
    featCache[c.id] = readFeatures(cv);
  } catch (e) {
    console.warn("스티커 표정 읽기 실패", e);
    finderErrMsg =
      "스티커 읽기 오류: " + String((e && e.message) || e).slice(0, 50);
    featFailed.add(c.id); // 저장은 안 함 → 새로고침하면 다시 시도
    return;
  }
  saveFeatCacheSoon();
}

// 웹캠 한 장을 거울 방향으로 (스티커 사진과 같은 방향)
function mirroredFrame(cv, W) {
  const H = Math.round((W * CAM_H) / CAM_W);
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  ctx.setTransform(-1, 0, 0, 1, W, 0);
  ctx.drawImage(video.elt, 0, 0, W, H);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return cv;
}

function rankStickers(scoreOf) {
  return finderPool()
    .filter((c) => scoreOf(c) !== undefined)
    .sort((a, b) => scoreOf(a) - scoreOf(b))
    .slice(0, FINDER_COLS * FINDER_ROWS);
}

// Enter → 3초 뒤 찍힌 사진 한 장으로 최종 결과 고르기
function startFinderCountdown() {
  if (!faceLM || !video.elt.videoWidth) {
    showHint("표정 모델을 불러오는 중이에요");
    return;
  }
  finderShot = null;
  finderCountdown = millis();
}

function takeFinderShot() {
  finderCountdown = null;
  const frame = mirroredFrame(document.createElement("canvas"), 960); // 보여줄 사진 겸 읽을 사진
  let feat;
  try {
    feat = averagedLive(readFeatures(frame)); // 찰칵 직전 몇 프레임과 평균
  } catch (e) {
    console.warn(e);
    showHint("표정을 읽지 못했어요");
    return;
  }
  if (!feat.faces.length && !feat.hands.length)
    showHint("얼굴이나 손이 안 보여요");
  // 아직 안 읽은 스티커도 이 순간 전부 읽어서 비교
  for (const c of finderPool())
    if (!featCache[c.id] && !featFailed.has(c.id)) analyzeSticker(c);
  const score = new Map(
    finderPool()
      .filter((c) => featCache[c.id])
      .map((c) => [c.id, featDist(feat, featCache[c.id])]),
  );
  finderShot = { frame, ranked: rankStickers((c) => score.get(c.id)) };
}

function updateLiveFeatures() {
  if (millis() - lastLiveAt < FINDER_EVERY || !video.elt.videoWidth) return;
  lastLiveAt = millis();
  if (!finderCanvas) finderCanvas = document.createElement("canvas");
  mirroredFrame(finderCanvas, 640);
  try {
    liveFeat = averagedLive(readFeatures(finderCanvas));
    finderErrMsg = "";
  } catch (e) {
    console.warn(e);
    finderErrMsg =
      "웹캠 인식 오류: " + String((e && e.message) || e).slice(0, 50);
    return;
  }
  // 점수 다시 계산 (부드럽게)
  for (const c of finderPool()) {
    const f = featCache[c.id];
    if (!f) continue;
    const d = featDist(liveFeat, f);
    const prev = finderScores.get(c.id);
    finderScores.set(
      c.id,
      prev === undefined ? d : lerp(prev, d, FINDER_SMOOTH),
    );
  }
}

function finderRects() {
  const b = bookRect();
  const hw = (b.w - FINDER_GAP) / 2;
  return {
    cam: { x: b.x, y: b.y, w: hw, h: b.h },
    res: { x: b.x + hw + FINDER_GAP, y: b.y, w: hw, h: b.h },
  };
}

function inFinder(mx, my) {
  const { cam, res } = finderRects();
  const inR = (r) =>
    mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h;
  return inR(cam) || inR(res);
}

function drawFinder() {
  const { cam, res } = finderRects();
  const ctx = drawingContext;

  // 뒤 화면은 흰색으로 완전히 가림 (뒤에 웹캠이 비치지 않게)
  noStroke();
  fill(255);
  rect(0, 0, width, height);

  // 왼쪽: 웹캠 (칸을 꽉 채우게 잘라서, 거울 방향)
  drawPaper(cam.x, cam.y, cam.w, cam.h);
  if (video.elt.videoWidth) {
    const s = Math.max(cam.w / CAM_W, cam.h / CAM_H);
    const vw = CAM_W * s,
      vh = CAM_H * s;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cam.x, cam.y, cam.w, cam.h);
    ctx.clip();
    if (finderShot) {
      // 찍힌 사진 (이미 거울 방향)
      ctx.drawImage(
        finderShot.frame,
        cam.x + (cam.w - vw) / 2,
        cam.y + (cam.h - vh) / 2,
        vw,
        vh,
      );
    } else {
      ctx.translate(cam.x + (cam.w + vw) / 2, cam.y + (cam.h - vh) / 2);
      ctx.scale(-1, 1);
      ctx.drawImage(video.elt, 0, 0, vw, vh);
    }
    ctx.restore();
  }

  // 카운트다운 숫자 (홈 화면과 같은 모양, 웹캠 칸 가운데)
  if (finderCountdown !== null) {
    const el = millis() - finderCountdown;
    if (el >= COUNTDOWN_MS) takeFinderShot();
    else {
      noStroke();
      fill(255);
      textFont("Pretendard");
      textStyle(BOLD);
      textSize(160);
      textAlign(CENTER, CENTER);
      ctx.shadowColor = "rgba(0,0,0,0.35)";
      ctx.shadowBlur = 24;
      text(
        max(1, ceil((COUNTDOWN_MS - el) / 1000)),
        cam.x + cam.w / 2,
        cam.y + cam.h / 2,
      );
      ctx.shadowBlur = 0;
      ctx.shadowColor = "rgba(0,0,0,0)";
      textStyle(NORMAL);
    }
  }

  // 오른쪽: 결과 종이
  drawPaper(res.x, res.y, res.w, res.h);

  let status = "";
  if (finderError)
    status =
      "찾아보기 모델을 불러오지 못했어요" +
      (finderErrMsg ? " · " + finderErrMsg : "");
  else if (finderErrMsg) status = finderErrMsg;
  else if (!faceLM) status = "표정 모델을 불러오는 중…";
  else if (finderShot)
    status = "이 표정과 가장 닮은 스티커예요 · Enter 다시 찍기";
  else {
    analyzeNextSticker();
    updateLiveFeatures();
    const pool = finderPool();
    const done = pool.filter(
      (c) => featCache[c.id] || featFailed.has(c.id),
    ).length;
    if (finderCountdown !== null) status = "그대로 있어요!";
    else if (done < pool.length)
      status = "스티커 읽는 중 " + done + "/" + pool.length;
    else if (liveFeat && !liveFeat.faces.length && !liveFeat.hands.length)
      status = "얼굴이나 손을 비춰 주세요";
    else if (featFailed.size)
      status =
        "스티커 " + featFailed.size + "개를 읽지 못했어요 · Enter로 찍기";
    else status = "표정 · 손동작으로 찾는 중 · Enter로 찍기";
  }
  drawDateBox(
    status,
    cam.x + cam.w / 2,
    cam.y + cam.h - PAPER_DATE_MARGIN,
    PAPER_DATE_SIZE,
    PAPER_DATE_H,
    false,
  );

  // 비슷한 순서대로 결과 칸에 놓기
  dragTargets = [];
  // 찍었으면 그 사진의 결과로 고정, 아니면 실시간
  const ranked = finderShot
    ? finderShot.ranked
    : rankStickers((c) => finderScores.get(c.id));
  if (!ranked.length) {
    noStroke();
    fill(160);
    textFont("Pretendard");
    textStyle(NORMAL);
    textSize(15);
    textAlign(CENTER, CENTER);
    text(
      finderPool().length
        ? "비슷한 스티커를 찾고 있어요"
        : "아직 스티커가 없어요",
      res.x + res.w / 2,
      res.y + res.h / 2,
    );
    return;
  }
  const pad = res.w * 0.05;
  const cw = (res.w - pad * 2) / FINDER_COLS,
    ch = (res.h - pad * 2) / FINDER_ROWS;
  ranked.forEach((c, i) => {
    const col = i % FINDER_COLS,
      row = floor(i / FINDER_COLS);
    const x = res.x + pad + col * cw,
      y = res.y + pad + row * ch;
    const ip = cw * 0.08;
    const drawn = drawStickerFit(c, x + ip, y + ip, cw - ip * 2, ch - ip * 2);
    dragTargets.push({ c, rect: drawn }); // 콜렉트북처럼 끌어서 내보내기 가능
  });
}

// 찾아보기 버튼: 오른쪽 아래, 다른 버튼과 같은 모양
function finderBtnRect() {
  const label = "찾아보기";
  const sh = roughShape(label, BTN_TEXT, 700, BTN_PAD, BTN_ROUGH);
  return {
    key: "finder",
    label,
    sh,
    x: width - BTN.margin - sh.w,
    y: height - BTN.margin - sh.h,
    w: sh.w,
    h: sh.h,
  };
}

// ─────────────────────────────────────────────
// 설정 — 보드 종이 위에 지금 상태를 적고, 아래에 로그아웃 버튼
// ─────────────────────────────────────────────
const SET_TEXT = 18; // 글자 크기
const SET_LEADING = 36; // 줄 간격
const SET_PAD = 48; // 종이 안쪽 여백 (px)

function settingsLines() {
  const model = segError
    ? "불러오지 못함"
    : segReady
      ? "준비됨"
      : "불러오는 중";
  return [
    ["사용자", me ? userOf(me).name : "—"],
    ["저장소", storageStatus()],
    ["오려내기 모델", model],
  ];
}

// 설정 종이: 찾아보기 왼쪽 칸과 같은 크기·위치 (보드 종이 가로 반, 왼쪽에 붙음)
function settingsPaperRect() {
  const b = bookRect();
  const w = (b.w - FINDER_GAP) / 2;
  return { x: b.x, y: b.y, w, h: b.h };
}

// 설정 버튼들
//   목록 바로 아래: [확장 프로그램 다운] [사용 방법] (위아래로)
//   종이 왼쪽 아래 구석: [로그아웃]
const EXT_ZIP_URL = "sticker-drop-extension.zip"; // index.html과 같은 폴더에 둔 압축 파일
let settingsPanel = null; // 오른쪽에 펼친 종이: null / "help" (사용 방법) / "ext" (확장 프로그램)

function settingsButtons() {
  const b = settingsPaperRect();
  const mk = (key, label, x, y) => {
    const sh = roughShape(label, BTN_TEXT, 700, BTN_PAD, BTN_ROUGH);
    return { key, label, sh, x, y, w: sh.w, h: sh.h };
  };
  const x = b.x + SET_PAD;
  const y0 = b.y + SET_PAD + SET_LEADING * (settingsLines().length + 1);
  const ext = mk("ext", "확장 프로그램 다운", x, y0);
  const help = mk("help", "사용 방법", x, y0 + ext.h + 14);
  const out = mk("logout", "로그아웃", x, 0);
  out.y = b.y + b.h - SET_PAD - out.h;
  return [ext, help, out];
}

function settingsButtonAt(mx, my) {
  if (mode !== "settings") return null;
  const list = settingsButtons();
  if (settingsPanel === "ext") list.push(extDownloadRect());
  const r = list.find(
    (r) => mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h,
  );
  return r ? r.key : null;
}

function logoutRect() {
  return settingsButtons()[2];
}

// 투박한 버튼 하나 (보드·콜렉트북 버튼과 같은 모양: 검은 윤곽선 + 흰 바탕, 올리거나 켜지면 검정)
function drawRoughButton(r, filled) {
  const ctx = drawingContext;
  const path = () => {
    ctx.beginPath();
    r.sh.pts.forEach((p, i) =>
      i ? ctx.lineTo(r.x + p.x, r.y + p.y) : ctx.moveTo(r.x + p.x, r.y + p.y),
    );
    ctx.closePath();
  };
  const bg = filled ? "#000" : "#fff";
  uiShadow(ctx, path, bg, BTN_STROKE);
  path();
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineJoin = "round";
  ctx.lineWidth = BTN_STROKE;
  ctx.strokeStyle = "#000";
  ctx.stroke();
  noStroke();
  fill(filled ? 255 : 0);
  textFont("Pretendard");
  textStyle(BOLD);
  textSize(BTN_TEXT);
  textAlign(LEFT, BASELINE);
  text(r.label, r.x + r.sh.textX, r.y + r.sh.baseY);
  textStyle(NORMAL);
  shineInPath(ctx, path, shineProgress(), {
    x: r.x - 4,
    y: r.y - 4,
    w: r.w + 8,
    h: r.h + 8,
  });
}

// 설정 오른쪽 종이에 펼치는 글 (h: 소제목, p: 문단, li: 점 목록, n: 번호 목록)
const HELP_DOC = [
  { h: "시작" },
  {
    li: "처음 화면에서 내 이름을 누르고, 비밀번호(내 생일 4자리, 예: 3월 7일 → 0307)를 입력하면 시작해요. 사람마다 스티커 테두리 색이 정해져 있어요.",
  },
  {
    li: "한 번 들어가면 이 기기에선 새로고침해도 그대로 유지돼요. 다른 사람으로 바꾸려면 설정 → 로그아웃 (또는 U 키) 후 다시 비밀번호를 입력해요.",
  },
  { h: "스티커 만들기 (홈)" },
  {
    li: "카메라 화면에 오려질 영역이 내 색 점선으로 계속 보여요. (P 키로 켜고 끄기)",
  },
  {
    li: "Enter를 누르면 3초 카운트다운 뒤 찰칵, 사람 모양대로 오려져요. 카운트다운 중 Esc를 누르면 취소돼요.",
  },
  { li: "여러 명이 같이 찍히면 한 스티커에 함께 담겨요." },
  { li: "다 오려지면 자동으로 보드로 넘어가요." },
  { h: "보드" },
  {
    li: "오늘 다섯 명이 만든 스티커가 모두 보여요. 옮기고 고치는 건 내 스티커만 돼요.",
  },
  { li: "왼손 엄지와 검지 사이를 벌리거나 좁혀서 새 스티커 크기를 정해요." },
  {
    li: "왼손을 왼쪽이나 오른쪽으로 기울이면 스티커가 그만큼 돌아가요. 살짝만 기울이면 똑바로 붙어요.",
  },
  {
    li: "오른손 엄지와 검지를 꼬집으면 스티커를 잡고, 손을 움직이면 따라오고, 떼면 그 자리에 붙어요.",
  },
  {
    li: "이미 붙인 내 스티커 위에서 오른손으로 꼬집으면 다시 떼서 옮길 수 있어요.",
  },
  { li: "내 스티커를 마우스로 클릭하면 메뉴가 나와요: 텍스트(글 달기) · 삭제" },
  { h: "콜렉트북" },
  {
    li: "만든 스티커가 전부 자동으로 모여요. 오늘 만든 스티커도 보드와 콜렉트북에 같이 보여요. 맨 아래가 가장 최근이에요.",
  },
  {
    li: "콜렉트북 버튼 아래 이름을 눌러 다른 사람 콜렉트북이나 모두의 콜렉트북을 볼 수 있어요.",
  },
  {
    li: "스티커를 클릭하면 크게 보기 (날짜 · 텍스트). 내 콜렉트북의 내 스티커는 여기서 삭제할 수 있어요.",
  },
  {
    li: "스티커를 끌어서 카톡, 바탕화면 등에 놓으면 테두리 없는 PNG 사진으로 들어가요.",
  },
  { h: "찾아보기" },
  {
    li: "오른쪽 아래 찾아보기 버튼을 누르면 왼쪽엔 웹캠, 오른쪽엔 지금 내 표정 · 손동작과 닮은 스티커가 나와요.",
  },
  {
    li: "Enter를 누르면 3초 뒤 찍힌 사진으로 최종 결과가 골라져요. 다시 Enter를 누르면 다시 찍어요.",
  },
  {
    li: "결과 스티커도 끌어서 내보낼 수 있어요. 닫기: 버튼 다시 누르기 · 창 밖 클릭 · Esc",
  },
  { h: "단축키" },
  { li: "B 보드 · K 콜렉트북 · U 사람 다시 고르기 · P 오려질 영역 보기" },
  { li: "S 마지막 스티커 PNG 저장 · C 두 번 내 스티커 모두 지우기" },
];

const EXT_DOC = [
  { h: "왜 필요한가요?" },
  {
    p: "인스타그램 웹 DM 입력창은 다른 창에서 끌어온 사진을 바로 받지 않아요. 이 확장 프로그램을 크롬에 설치하면, 스티커를 DM 창에 끌어다 놓을 때 사진을 붙여넣은 것처럼 넣어 줘요.",
  },
  { h: "필요한 것" },
  { li: "컴퓨터용 크롬 (사파리 · 휴대폰에서는 안 돼요)" },
  { li: "인스타그램 웹(instagram.com)에 로그인된 상태" },
  { h: "설치하기" },
  { n: "위 버튼으로 압축 파일을 받아서 압축을 풀어요." },
  {
    n: "풀린 폴더를 지우지 않을 곳에 둬요. 크롬이 이 폴더를 계속 읽어서, 옮기거나 지우면 작동하지 않아요.",
  },
  { n: "크롬 주소창에 chrome://extensions 를 입력해서 열어요." },
  { n: "오른쪽 위 '개발자 모드'를 켜요." },
  {
    n: "왼쪽 위 '압축해제된 확장 프로그램을 로드합니다'를 누르고 풀어 둔 폴더를 골라요.",
  },
  { n: "이미 열려 있던 인스타그램 탭은 새로고침해요." },
  { h: "사용하기" },
  { li: "크롬에서 인스타그램 DM 대화방을 열어요." },
  { li: "콜렉트북이나 찾아보기에서 스티커를 끌어 DM 입력창 근처에 놓아요." },
  { li: "화면 아래에 '스티커를 붙였어요'가 뜨면 보내기를 누르면 돼요." },
  { h: "알아둘 점" },
  {
    li: "instagram.com에서만 작동하고, 끌어다 놓은 스티커 사진만 다뤄요. 따로 권한을 요청하지 않아요.",
  },
  {
    li: "확장 프로그램을 새로 받으면 chrome://extensions에서 새로고침(↻)을 누르고 인스타그램 탭도 새로고침해요.",
  },
];

// 오른쪽 종이 (찾아보기 오른쪽 칸 자리)
function settingsSideRect() {
  const s = settingsPaperRect();
  return { x: s.x + s.w + FINDER_GAP, y: s.y, w: s.w, h: s.h };
}

// 확장 프로그램 창 맨 위 "확장 프로그램 다운받기" 버튼
function extDownloadRect() {
  const b = settingsSideRect();
  const label = "확장 프로그램 다운받기";
  const sh = roughShape(label, BTN_TEXT, 700, BTN_PAD, BTN_ROUGH);
  // 제목("인스타그램 DM용 확장 프로그램") 바로 아래
  return {
    key: "extdl",
    label,
    sh,
    x: b.x + SET_PAD,
    y: b.y + SET_PAD + SET_LEADING + 4,
    w: sh.w,
    h: sh.h,
  };
}

// 글자 폭에 맞춰 줄 나누기 (띄어쓰기 기준, 너무 긴 낱말은 글자 단위)
function wrapToWidth(str, maxW) {
  const out = [];
  let line = "";
  for (const word of str.split(" ")) {
    const t = line ? line + " " + word : word;
    if (textWidth(t) <= maxW) {
      line = t;
      continue;
    }
    if (line) out.push(line);
    line = "";
    let piece = "";
    for (const ch of word) {
      if (textWidth(piece + ch) > maxW && piece) {
        out.push(piece);
        piece = "";
      }
      piece += ch;
    }
    line = piece;
  }
  if (line) out.push(line);
  return out;
}

const DOC_SIZE = 17; // 사용 방법 · 확장 프로그램 본문 글자 크기
let settingsScroll = 0; // 오른쪽 종이 글 스크롤
let docMaxScroll = 0;

// 글 블록들을 종이 안에 그리기 — 넘치면 마우스 휠로 스크롤
function drawDoc(doc, x, y, w, maxH) {
  textFont("Pretendard");
  textAlign(LEFT, TOP);
  noStroke();
  fill(0);
  const layout = (size) => {
    const lead = size * 1.6,
      gapH = size * 0.9,
      ind = size * 1.3;
    const rows = [];
    let yy = 0,
      num = 0;
    for (const blk of doc) {
      if (blk.h) {
        if (rows.length) yy += gapH;
        textStyle(BOLD);
        textSize(size + 1);
        rows.push({ t: blk.h, x: 0, y: yy, b: true, s: size + 1 });
        yy += lead + 2;
        num = 0;
        continue;
      }
      textStyle(NORMAL);
      textSize(size);
      const mark = blk.li ? "·" : blk.n ? ++num + "." : "";
      const body = blk.li || blk.n || blk.p;
      const off = mark ? ind : 0;
      const lines = wrapToWidth(body, w - off);
      if (mark) rows.push({ t: mark, x: 0, y: yy, s: size });
      for (const ln of lines) {
        rows.push({ t: ln, x: off, y: yy, s: size });
        yy += lead;
      }
      if (blk.p) yy += size * 0.4;
    }
    return { rows, h: yy };
  };
  // 글자 크기는 고정 (사용 방법 · 확장 프로그램 똑같이), 넘치면 스크롤
  const L = layout(DOC_SIZE);
  docMaxScroll = max(0, L.h - maxH);
  settingsScroll = constrain(settingsScroll, 0, docMaxScroll);
  const ctx = drawingContext;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - 4, y, w + 8, maxH);
  ctx.clip(); // 종이 안쪽 글 영역 밖은 안 보이게
  for (const r of L.rows) {
    const ry = y + r.y - settingsScroll;
    if (ry < y - 40 || ry > y + maxH) continue;
    textStyle(r.b ? BOLD : NORMAL);
    textSize(r.s);
    text(r.t, x + r.x, ry);
  }
  ctx.restore();
  textStyle(NORMAL);
  // 더 내려갈 글이 있으면 아래에 옅게 흐려지는 표시
  if (settingsScroll < docMaxScroll - 1) {
    const g = ctx.createLinearGradient(0, y + maxH - 36, 0, y + maxH);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(1, "rgba(255,255,255,1)");
    ctx.fillStyle = g;
    ctx.fillRect(x - 4, y + maxH - 36, w + 8, 36);
  }
}

function drawSettingsHelp() {
  const b = settingsSideRect();
  drawPaper(b.x, b.y, b.w, b.h);
  noStroke();
  fill(0);
  textFont("Pretendard");
  textAlign(LEFT, TOP);
  textSize(SET_TEXT); // 설정 목록(사용자 등)과 같은 크기
  textStyle(BOLD);
  text("사용 방법", b.x + SET_PAD, b.y + SET_PAD);
  const top = b.y + SET_PAD + SET_LEADING + 10;
  drawDoc(
    HELP_DOC,
    b.x + SET_PAD,
    top,
    b.w - SET_PAD * 2,
    b.y + b.h - SET_PAD - top,
  );
}

function drawSettingsExt(hoverKey) {
  const b = settingsSideRect();
  drawPaper(b.x, b.y, b.w, b.h);
  // 맨 위: 제목 (설정 목록과 같은 크기)
  noStroke();
  fill(0);
  textFont("Pretendard");
  textAlign(LEFT, TOP);
  textSize(SET_TEXT);
  textStyle(BOLD);
  text("인스타그램 DM용 확장 프로그램", b.x + SET_PAD, b.y + SET_PAD);
  textStyle(NORMAL);
  // 그 아래: 다운받기 버튼
  const r = extDownloadRect();
  drawRoughButton(r, hoverKey === "extdl");
  const top = r.y + r.h + 28;
  drawDoc(
    EXT_DOC,
    b.x + SET_PAD,
    top,
    b.w - SET_PAD * 2,
    b.y + b.h - SET_PAD - top,
  );
}

// 확장 프로그램 압축 파일 받기 (파일이 없으면 안내)
function downloadExtension() {
  fetch(EXT_ZIP_URL, { method: "HEAD" })
    .then((r) => {
      if (!r.ok) throw new Error(r.status);
      const a = document.createElement("a");
      a.href = EXT_ZIP_URL;
      a.download = "sticker-drop-extension.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
    })
    .catch(() =>
      showHint("sticker-drop-extension.zip 파일이 index.html 옆에 없어요"),
    );
}

function drawSettings() {
  background(255);
  const b = settingsPaperRect();
  drawPaper(b.x, b.y, b.w, b.h); // 보드와 같은 종이 (반 크기)
  const lines = settingsLines();

  // 이름: 값 (종이 위에 적은 글씨처럼, 검은 글씨)
  noStroke();
  fill(0);
  textFont("Pretendard");
  textAlign(LEFT, TOP);
  textSize(SET_TEXT);
  let labelW = 0;
  textStyle(BOLD);
  for (const [k] of lines) labelW = max(labelW, textWidth(k));
  lines.forEach(([k, v], i) => {
    const y = b.y + SET_PAD + i * SET_LEADING;
    textStyle(BOLD);
    text(k, b.x + SET_PAD, y);
    textStyle(NORMAL);
    text(v, b.x + SET_PAD + labelW + 28, y);
  });

  const hoverKey = finderOpen ? null : settingsButtonAt(mouseX, mouseY);
  for (const r of settingsButtons())
    drawRoughButton(r, hoverKey === r.key || r.key === settingsPanel);
  if (settingsPanel === "help") drawSettingsHelp();
  if (settingsPanel === "ext") drawSettingsExt(hoverKey);
}

// 로그아웃: 사람 고르는 처음 화면으로
function logout() {
  if (activeCap) placeActive(); // 들고 있던 스티커는 그 자리에 붙여 두고
  setMode("pick");
  resetPin();
  me = null;
  bookOwner = null;
  try {
    localStorage.removeItem(ME_KEY); // 다음에 열 때 다시 고르기
  } catch (e) {}
  finderOpen = false;
}
