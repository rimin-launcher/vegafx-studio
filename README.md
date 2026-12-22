# VegaFX AI Studio v2.0

**원본 영상 + 내 소스(인물 사진·영상·목소리)만 올리면 PC 로컬 Python/NVIDIA GPU AI 엔진이 보컬·반주 분리, WORLD/Seed-VC 고품질 음조절, LivePortrait 표정·립싱크 및 모션·색감 합성을 자동으로 처리해 완성 MP4를 생성**하는 심플 AI 자동 합성 스튜디오 (+ 고급 Sony Vegas / After Effects 멀티트랙 타임라인 편집기 내장)입니다.

## 빠른 시작: PC 로컬 Python / GPU AI 서버 실행

### 1. Windows PC (원클릭)
1. **`ai-backend\start_ai_server.bat`** 더블클릭 → Python 가상환경 + WORLD 보코더 + OpenCV + FastAPI 서버 자동 실행 (`http://127.0.0.1:8765`)
2. *(NVIDIA GPU 보유 시 강력 권장)* **`ai-backend\install_gpu_models.bat`** 더블클릭 → PyTorch CUDA 12.4 + **Demucs v4(보컬/반주 분리)** + **Seed-VC(제로샷 AI 커버)** + **LivePortrait(얼굴 표정·고개·립싱크 AI 재연)** + **rembg(AI 누끼)** 자동 설치
3. 안드로이드 폰 앱에서 같은 Wi-Fi의 PC 콘솔에 표시된 `http://192.168.x.x:8765` 주소를 입력하면 **폰에서도 PC GPU로 AI 합성 및 MP4 다운로드** 가능!

### 2. Linux / macOS
```bash
./ai-backend/start_ai_server.sh
# 선택: GPU 딥러닝 모델 팩 설치
./ai-backend/install_gpu_models.sh
```

## 주요 기능

1. **하이브리드 멀티트랙 타임라인 (Vegas + After Effects)**
   - 비디오 / 오디오 / 자막·모션 트랙 무제한 추가, 음소거(M), 솔로(S), 잠금, 트랙 볼륨 조절
   - 선택 도구(`V`), 자르기/분할 도구(`C`), 현재 위치 분할(`S`), 트림(좌/우 핸들), 리플 삭제(`Shift+Del`), 자석 스냅(`N`)
   - 오디오 파형(Waveform) 실시간 표시, 페이드 인·아웃 시각화, 볼륨 오토메이션 엔벨로프 곡선
   - 트랙별 확장 키프레임 레인 및 실행 취소/다시 실행(`Ctrl+Z` / `Ctrl+Y`)

2. **키프레임 애니메이션 & Cubic-Bezier 그래프 에디터**
   - 위치(X/Y), 크기(X/Y), 회전, 불투명도, 볼륨, 밝기, 블러, 글로우 키프레임 지원
   - 프리뷰 모니터 위에서 레이어 직접 드래그·크기 조절·회전(Transform Gizmo)
   - `Linear`, `Ease In`, `Ease Out`, `Ease In-Out`, `Bounce`, `Elastic`, `Hold`, **커스텀 Cubic-Bezier 핸들 드래그** 지원

3. **크로마키 & 색보정·비주얼 이펙트**
   - YCbCr 색차 기반 그린스크린/블루스크린 크로마키(유사도·경계 부드러움·스필 억제)
   - 블렌드 모드(`Normal`, `Screen`, `Multiply`, `Overlay`, `Add`, `Lighten`, `Darken`, `Difference`)
   - 색보정(밝기·대비·채도·색조·비네팅·블러·글로우) 및 원클릭 이펙트 프리셋, 5종 영상 트랜지션

4. **애니메이션 자막 & 도형 모션 레이어**
   - 다중 줄 자막, 외곽선/그림자/배경 박스, 6종 텍스트 애니메이션(`Fade Up`, `Pop Scale`, `Typewriter`, `Slide In`, `Glitch Reveal`, `Beat Pulse`)
   - 벡터 도형 레이어(사각형, 원형, 링, 삼각형, 별, 배지)

5. **AI 음조절 (VocalShifter · 음MAD 피치 합성) & AI 오디오 믹싱 엔진 (오프라인 로컬 DSP)**
   - **AI 음조절 피아노 롤 스튜디오 (`VocalShifter` 스타일)**:
     - 가이드 음악/노래에서 YIN 알고리즘으로 멜로디 기본 주파수(F0 음정 곡선)와 노트를 자동 추출
     - **대사 피치 전이 모드**: 소스 영상/대사의 말을 유지한 채 원곡 멜로디를 따라 부르도록 프레임별 피치 시프트 합성
     - **음MAD 노트 합성(OtoMAD/YTPMV) 모드**: 소스의 가장 선명한 음절을 추출해 원곡의 모든 음정에 맞춰 연주 + 옵션으로 **영상 음정 싱크 컷(좌우 반전·줌)** 자동 생성
     - `C3–C6` 피아노 롤 직접 그리기(`PIT`), 직선 평탄화 도구, 반음 스냅, `FOR`(포먼트), `TIME`(시간 늘리기), `BRE`(부드러움 완화), `바이브라토(Ctrl+B)` 지원 및 원곡과 함께 즉시 미리듣기
   - **AI 오디오 자동 믹싱 & 오토 덕킹**:
     - 영상/음악 추가 시 Radix-2 FFT 스펙트럼, 라우드니스(LUFS), 피크 dB, 음성 활동 구간(VAD), BPM/비트 타임스탬프 자동 분석
     - 라우드니스 정규화(-14/-16/-12 LUFS), 적응형 3-Band EQ, 대사 구간 BGM 오토 덕킹 키프레임, 비트 반응 Scale+Glow 애니메이션 생성

6. **AI 원본영상 자동 제작 스튜디오 (Reference Auto-Clone / Remake)**
   - 원본(레퍼런스) 영상을 업로드하면 AI가 최대 48프레임 비주얼 샘플링 + 오디오 DSP로 **장면 전환(컷 타이밍)·색감/명암/비네팅·움직임 강도·트랜지션·BPM/비트·멜로디(F0)**를 자동 추출
   - 내 영상/이미지 소스만 선택하면 원본과 동일하거나 유사한 구조의 멀티트랙 타임라인을 원클릭 자동 제작
   - **3가지 제작 모드**: `원본 스타일 리메이크`(컷+색감+모션+트랜지션), `원본 음MAD / YTPMV`(원본 멜로디 TD-PSOLA 자동 음조절 + 비트 좌우 반전 컷), `원본 화면 합성(오버레이/PiP)`(원본 영상 위에 내 소스 크로마키/스크린/PiP 합성)

7. **프로젝트 저장/열기 & 영상 내보내기**
   - `.vegafx` 프로젝트 저장/불러오기 (`Ctrl+S`)
   - **Electron 데스크톱 모드**: FFmpeg(`ffmpeg-static` 또는 시스템 FFmpeg) 기반 H.264 `.mp4` / VP9 `.webm` + 48kHz 스테레오 오디오 믹스다운(AI 라우드니스 정규화 포함) 렌더링
   - **브라우저 프리뷰 모드**: MediaRecorder 기반 WebM/MP4 내보내기 지원

---

## 로컬 PC 실행 및 빌드 방법

### 1. 의존성 설치
```bash
npm install
```
> **참고 (npm v12 이상 사용자)**: `electron` 및 `ffmpeg-static` 바이너리 다운로드 스크립트가 차단되는 환경이라면 아래 명령으로 승인 후 설치하세요.
> ```bash
> npm install-scripts approve electron ffmpeg-static
> npm rebuild electron ffmpeg-static
> ```

### 2. Electron 데스크톱 앱 개발 모드 실행
```bash
npm run electron:dev
```

### 3. 프로덕션 빌드 후 데스크톱 앱 실행
```bash
npm run electron:start
```

### 4. 설치 파일(인스톨러) 패키징
- **Windows (.exe / 포터블)**: `npm run dist:win`
- **macOS (.dmg)**: `npm run dist:mac`
- **Linux (.AppImage)**: `npm run dist:linux`

### 5. 테스트 실행
```bash
npm test
```

---

## 안드로이드 모바일 버전 (Android App / APK & PWA)

VegaFX Studio는 900px 이하 모바일 화면 및 안드로이드 앱 실행 시 **터치 전용 모바일 스튜디오 모드**로 자동 전환됩니다. (태블릿·데스크톱에서도 상단 아이콘으로 데스크톱 ↔ 모바일 뷰 즉시 전환 가능)

- **멀티터치 프리뷰 조작**: 한 손가락 드래그(이동), 두 손가락 핀치(크기 조절) 및 회전(트위스트)
- **하단 5탭 드로어 UX**: `미디어` · `속성(크로마키/EQ)` · `이펙트` · `AI 오디오` · `키프레임 그래프`
- **안드로이드 네이티브 파일 저장 & 공유**: `@capacitor/filesystem` + `@capacitor/share` 연동으로 렌더링 영상 및 `.vegafx` 프로젝트를 `Documents/VegaFX/`에 저장하고 즉시 공유

### Android APK 빌드 방법
```bash
# 1. 웹 빌드 결과를 android/ 네이티브 프로젝트에 동기화
npm run android:sync

# 2. Gradle로 디버그 APK 직접 빌드
npm run android:apk
# 생성 경로: android/app/build/outputs/apk/debug/app-debug.apk

# 또는 Android Studio에서 열어 기기 실행 / 서명된 Release APK·AAB 생성
npm run android:open
```

### Android Chrome PWA로 설치 없이 바로 사용하기
안드로이드 Chrome에서 배포된 웹 주소(또는 로컬 네트워크 `vite --host`)에 접속한 뒤 메뉴 → **홈 화면에 추가**를 선택하면 앱처럼 전체 화면으로 실행할 수 있습니다.

## 단축키

| 단축키 | 기능 |
|---|---|
| `Space` | 재생 / 일시정지 |
| `V` / `C` | 선택 도구 / 자르기(분할) 도구 |
| `S` | 현재 재생 위치에서 선택 클립 분할 |
| `N` | 자석 스냅(클립 경계·재생 헤드·비트 마커) 토글 |
| `G` | 키프레임 그래프 에디터 전환 |
| `Delete` / `Shift+Delete` | 클립 삭제 / 리플 삭제 |
| `,` / `.` | 이전 / 다음 프레임 이동 |
| `Home` / `End` | 타임라인 처음 / 끝 이동 |
| `Ctrl+Z` / `Ctrl+Y` | 실행 취소 / 다시 실행 |
| `Ctrl+S` | `.vegafx` 프로젝트 저장 |
