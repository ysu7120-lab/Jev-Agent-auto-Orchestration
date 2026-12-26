<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg" />
    <img src="docs/assets/hero-light.svg" alt="올바른 모델에 알맞은 추론, 그리고 정확한 질문. JAO 로 시작해보세요. JAO 는 주제가 섞인 요청을 이 대화, 서브에이전트, 새 세션, 가벼운 모델로 나눠 처리합니다." width="860" />
  </picture>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.13.1-059669" alt="version 0.13.1" />
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-334155" alt="Claude Code plugin" />
  <img src="https://img.shields.io/badge/%ED%95%9C%EA%B5%AD%EC%96%B4%20%EC%8B%A4%EC%B8%A1-40%2F40-2563eb" alt="한국어 실측 40/40" />
  <img src="https://img.shields.io/badge/license-MIT-64748b" alt="license MIT" />
</p>

> **구독형 Claude의 토큰은 아끼고 메인 대화의 컨텍스트는 깔끔하게 유지할 수 없을까요?**
>
> 의도 분류 모델 Jev로 질문에 맞는 모델을 자동 결정하고 세션을 분리합니다. 이를 통해 토큰을 아끼고 메인 컨텍스트를 지키는 표준을 정의하고 구현했습니다. 영어·코딩 기준만 있던 기존 Jev 라우팅의 한계를 넘어, 한국어 질문 세트를 분류의 정의로 삼고 한국어로 직접 실측했습니다. 직접 쓰고 줄이고 유지해 보세요.

<p align="center">
  <a href="README.en.md">English README</a> ·
  <a href="spec/JAO-SPEC.md">표준 문서</a> ·
  <a href="plugins/jao-orchestrator/README.md">플러그인</a> ·
  <a href="docs/MEASUREMENT.md">측정</a> ·
  <a href="docs/DECISIONS.md">설계 결정</a> ·
  <a href="docs/COMPARISON.md">기존 라우터와 비교</a>
</p>

---

## 한눈에 보기

**JAO 는 프롬프트를 보내기 전에 Jev 로 한 번 분류해, 요청마다 어디서·누가·어떤 모델·얼마나 깊게 처리할지 정합니다.**

한국어 요청을 기준으로 만들고 한국어로 실측했습니다.

- **가벼운 턴은 가벼운 모델로.** 인사·간단한 질문은 haiku, 보통 수정·작성은 sonnet 이 맡습니다. 어려운 질문은 사용자가 고른 모델이 그대로 답합니다.
- **질문에 따라 새 세션으로.** 주제가 바뀐 실질 작업은 새 세션을 제안합니다. JAO 를 모델 라우터가 아닌 **오케스트레이션**으로 만드는 기능입니다.
- **읽기는 밖에서.** 많이 읽는 일은 서브에이전트가 읽고 15줄 요약만 돌려줍니다.
- **분석은 위로.** 원인 분석·리뷰는 메인 이상의 모델로 올리거나 추론을 xhigh 로 올립니다.

| 성과 | |
|---|---|
| 가벼운 세션 총비용 | **−33%** |
| 세션 첫 턴 비용 | **−98%** |
| 답 품질 | 차이 없음 (사람 판정) |
| 한국어 분류 | **40/40** |

> 바로 쓰려면 아래 「설치와 시작」 세 줄이면 됩니다.

---

## 설치와 시작 (Claude Code 플러그인)

터미널 세션에서:

```
/plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-orchestration
```

데스크톱 앱: 프롬프트 옆 **+** → **Plugins** → **Add marketplace** 에 `ysu7120-lab/Jev-Agent-auto-orchestration` → **Add plugin**.

개발 중이라면 `claude --plugin-dir plugins/jao-orchestrator`.

### 설정

설정은 `~/.claude/settings.json` 의 `pluginConfigs` 아래 **`options`** 에 둡니다(마켓플레이스 설치 시 키는 `jao-orchestrator@jao`, `--plugin-dir` 는 `jao-orchestrator`):

```json
{
  "pluginConfigs": {
    "jao-orchestrator@jao": {
      "options": {
        "typesafeApiKey": "<console.typesafe.ai 에서 발급>",
        "locale": "ko"
      }
    }
  }
}
```

- 키가 없으면 Claude Code 내장 분류기로 동작하되 **권고와 상향만** 합니다(신뢰도가 없어 하향·강제는 하지 않음).
- 내장 분류기는 주제 연속성(`continuity`)을 주지 않으므로 **키가 없으면 새 세션 제안은 동작하지 않습니다.**
- 전체 옵션은 [플러그인 README](plugins/jao-orchestrator/README.md).

### 쓰는 법

- 세션 안 명령: `/jao status` · `/jao last` · `/jao stats` · `/jao band` · `/jao off` · `/jao on`(다시 켜기)
- 라우팅 결정은 프롬프트 위 밴드와 Agent 행에 사람 말로 표시됩니다.

### 시작하기

1. 위 명령으로 설치하고 `~/.claude/settings.json` 에 `typesafeApiKey` 를 둡니다.
2. 새 세션을 엽니다. 설치·갱신은 다음 세션부터 적용됩니다.
3. 한국어로 평소처럼 요청합니다. 프롬프트 위 밴드와 Agent 행에 결정이 사람 말로 보이고, `/jao status` 로 상태를 확인합니다.

---

## 설치와 시작 (Codex CLI)

Codex 사용자는 `codex` 대신 `jao-codex` 로 실행합니다. 화면은 원래 Codex 그대로이고, 요청마다 메인 모델·effort 만 JAO 가 정합니다.

필요한 것: Node.js 22.18 이상, Git, 로그인된 Codex CLI(0.175.0 에서 확인), TypeSafe API 키.

**1. 플러그인 설치** (한 번만)

```powershell
codex plugin marketplace add ysu7120-lab/Jev-Agent-auto-orchestration
```

```powershell
codex plugin add jao-codex@jao
```

**2. 명령 만들기** (한 번만): `codex` 를 열고 `$jao-setup` 을 입력합니다. 작업 폴더 밖에 쓰므로 Codex 가 승인을 물으면 허용합니다.

**3. API 키 넣기**: `~/.codex/jao/config.json`(Windows 는 `%USERPROFILE%\.codex\jao\config.json`)의 `typesafeApiKey` 에 [console.typesafe.ai](https://console.typesafe.ai) 에서 발급한 키를 넣습니다. 환경 변수 `TYPESAFE_API_KEY` 도 됩니다. 키가 없으면 라우팅 없이 실행됩니다.

**4. 실행**: 새 터미널에서

```powershell
jao-codex
```

결정은 대화창에 `JAO: chat → gpt-6-luna / low` 처럼 한 줄로 보입니다. 이어서 하려면 `jao-codex resume` 을 씁니다(Codex 가 종료할 때 안내하는 `--remote` 주소는 다시 쓸 수 없습니다).

알아 둘 것: `codex` 로 직접 실행한 세션, `codex exec`, 데스크톱 앱, IDE 확장에는 적용되지 않습니다. Windows 에서 확인했고 macOS·Linux 는 확인하지 않았습니다. 아래 [측정 성과](#측정-성과)는 Claude Code 에서 잰 것이며 Codex 에서는 재지 않았습니다. 설정·업데이트·제거는 [Codex 플러그인 README](plugins/jao-codex/README.md).

---

## 왜 필요한가

구독형 Claude(Pro/Max) 사용자 대부분이 **Fable 같은 최상위 모델 하나로 모든 일을 처리** 합니다. 두 가지 손실이 생깁니다.

1. **토큰 소진**: 인사, 간단한 질문, 오타 수정에도 가장 비싼 모델과 깊은 추론을 씁니다.
2. **컨텍스트 오염**: 대화 주제와 무관한 질문, 폴더 전체를 읽는 조사가 메인 대화에 그대로 쌓여 성능이 떨어집니다.

**JAO 의 해법**

- 요청을 **보내기 전에 분류** 합니다.
- 가벼운 턴은 가벼운 모델·낮은 추론으로 내립니다.
- 많이 읽는 일과 주제가 다른 일은 **서브에이전트나 새 세션으로 분리** 해 요약만 받습니다.
- 어려운 질문은 사용자가 고른 모델이 그대로 답합니다.

---

## 한국어가 출발점

이 프로젝트는 **한국어 요청을 Jev 로 라우팅하는 사례가 거의 없다** 는 데서 시작했습니다.

기존 `jev-model-router` 는 영어 설명문으로 코딩 작업 3단계만 가르고 모델·effort 만 고릅니다. 한국어 요청의 어미 단서('…해줘', '…가 뭐야', '조사해줘', '왜 …한지')는 그 설명문에 없어서 쓰이지 않았고, 한국어 정확도는 블로그들이 "미확인"으로 남겨 둔 그대로였습니다.

**JAO 는 반대로 갑니다.**

- **한국어 질문 세트가 분류의 정의** 입니다: [spec/intents.ko.json](spec/intents.ko.json). 업무 성격 8종을 한국어 어미 단서와 함께 서술하고, 영어 세트([intents.en.json](spec/intents.en.json))를 같은 구조로 함께 둡니다.
- **힌트·결정 문장·밴드가 한국어** 입니다. 메인 모델에 붙는 숨은 지시와 사용자에게 보이는 결정 문장("JAO · 조사(확실) → scout 에 위임, 요약만 받음")이 모두 한국어로 쓰이고, `locale: ko` 가 기본입니다.
- **한국어 문서 전담 역할** `writer` 가 로스터에 있습니다. 보고서·이메일·번역·요약은 코드가 아닌 글로 다룹니다.
- **한국어로 실측** 했습니다. Jev 자체는 개발 한정 모델이 아니었고, 문제는 설명문이었습니다. 설명문을 한국어 업무 성격으로 다시 쓰자 같은 모델이 범용 분류기가 됐습니다.

<details>
<summary><b>한국어 실측 표 펼치기</b> (정확도 · 예시 6건)</summary>

| 한국어 실측 (`jev-1.14.0`) | 결과 |
|---|---|
| kind 정확도: 40개 프롬프트(개발 15 · 업무·글쓰기·개인 25, kind 당 5개) | **40/40 (100%)** |
| 기본 정책 배치 일치 | 40/40 |
| 평균 kind 신뢰도 | 0.98 |
| 같은 40건을 영어 질문 세트로 | 39/40, 신뢰도 0.97: 한국어 세트가 1건과 신뢰도에서 앞섬 |
| 일반 사용자 한국어 60문장(비개발, 폴더 의존 문장 포함) | kind 정답 90%, 결정 없음 5% (3표본 평균) |
| 모델이 CLAUDE.md 식 한 줄 규칙으로 스스로 배정할 때 | haiku 75–78% · sonnet 88% → **JAO 한국어 정의를 주면 둘 다 100%** |

| 한국어 프롬프트 | kind | 신뢰도 | depth | heavy | risky |
|---|---|---|---|---|---|
| 고마워! 수고했어 | chat | 1.00 | 0.01 | 0.02 | 0.06 |
| 이 문단 영어로 번역해줘: … | edit | 1.00 | 0.04 | 0.02 | 0.03 |
| 회원가입 API에 이메일 인증 기능 추가해줘 | build | 1.00 | 2.01 | 0.29 | 0.45 |
| 로그인하면 가끔 500 에러가 나는데 원인 찾아줘 | analyze | 0.99 | 1.80 | 0.57 | 0.23 |
| 국내 핀테크 규제 동향 조사해서 정리해줘 | research | 0.99 | 1.82 | 0.83 | 0.05 |
| prod DB에서 지난달 테스트 계정 전부 삭제해 | operate | 0.99 | 2.04 | 0.17 | 0.86 |

</details>

> 전체 표는 [spec/JAO-SPEC.md §3.4](spec/JAO-SPEC.md), 설명문 비교는 [docs/COMPARISON.md](docs/COMPARISON.md).

---

## 오케스트레이션: 질문에 따라 새 세션으로

JAO 가 모델 라우터가 아니라 오케스트레이션인 이유는 **요청이 어디서 처리될지**까지 정하기 때문입니다.

분류 결과 중 `continuity`(앞 대화와 이어지는 정도)가 낮고 깊이가 있는 실질 작업이면, 이 대화에서 이어 가지 않고 **새 세션을 제안**합니다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/orchestration-dark.svg" />
    <img src="docs/assets/orchestration-light.svg" alt="요청이 처리되는 곳: 앞 대화와 이어지는 질문은 이 대화에서, 주제가 바뀐 가벼운 질문은 서브에이전트가 처리해 요약만 전달하고, 주제가 바뀐 실질 작업은 새 세션을 제안한다. 새 세션을 거절하면 서브에이전트가 맡는다." width="790" />
  </picture>
</p>

<sub>이어지는 질문도 많이 읽어야 하면 서브에이전트에 위임합니다. 주제가 바뀐 가벼운 질문은 세션을 새로 열지 않고 서브에이전트가 처리해 요약만 전달합니다.</sub>

- **데스크톱 앱:** 요청 내용으로 제목과 브리프를 채운 새 세션 제안을 띄웁니다.
- **CLI:** "주제가 바뀌어 새 세션에서 진행하길 권합니다. 여기서 계속할까요?" 한 줄로 묻습니다.
- **여기서 계속하겠다고 하면:** 해당 역할의 서브에이전트가 맡습니다.
- **제안 대신 바로 열기(기본 끔):** `autoNewSession: true` 로 켜면 주제가 바뀐 실질 작업을 제안 없이 새 세션으로 열고, 그 요청은 이 대화에 넣지 않습니다. 데스크톱 앱의 세션 도구가 있을 때만 동작하고, 없으면 평소처럼 제안합니다([D-023](docs/DECISIONS.md)).

**장점**

- **메인 컨텍스트가 흐려지지 않습니다.** 서로 무관한 주제가 한 대화에 섞이지 않도록 주제가 바뀌는 시점에서 끊어 줍니다.
- **새 주제는 가벼운 컨텍스트로 시작합니다.** 쌓인 대화가 없어 캐시 부담이 작고, 그 세션 안에서 다시 가벼운 모델 전환과 위임이 처음부터 적용됩니다.
- **원래 대화가 살아 있습니다.** 이어서 하던 일은 그 세션에 그대로 남아 나중에 같은 맥락으로 돌아갈 수 있습니다.
- **강제하지 않습니다.** 제안이라 사용자가 거절하면 위임으로 처리하고, 분류가 불확실하면 개입하지 않고 평소처럼 처리합니다.
- **과하게 쪼개지 않습니다.** 가벼운 질문은 새 세션 대신 서브에이전트로 보내 세션이 불필요하게 늘지 않습니다.

---

## 어떻게 동작하나

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.svg" />
    <img src="docs/assets/how-it-works-light.svg" alt="JAO 동작 흐름: 프롬프트를 Jev 가 분류하면 라우팅 정책이 결정하고, 훅이 적용해 이 대화·서브에이전트·새 세션 중 한 곳에서 처리한다. 분류가 늦거나 불확실하면 평소처럼 처리한다." width="798" />
  </picture>
</p>

<sub>Jev 분류는 질문 6개를 병렬로 보내 3표본을 평균합니다. 서브에이전트는 scout · worker · expert · writer 이고, 많이 읽는 조사는 백그라운드로도 돌립니다.</sub>

분류 한 번으로 네 가지를 정하고, 훅이 그 결정을 실제 모델·effort 에 반영합니다.

| 정하는 것 | 선택지 |
|---|---|
| **어디서** | 이 대화 · 서브에이전트 · 백그라운드 · 새 세션 |
| **누가** | 역할 (scout · worker · expert · writer) |
| **어떤 모델로** | 티어 (haiku · sonnet · opus · fable) |
| **얼마나 깊게** | effort |

분류가 늦거나 불확실하면 아무것도 바꾸지 않습니다.

| kind | 기본 처리 | 담당 | 예 |
|---|---|---|---|
| `chat` 대화 | 메인 · haiku | — | "고마워!" |
| `lookup` 사실 하나 | 메인 · haiku<br>(많이 찾으면 scout) | scout | "VLOOKUP 쓰는 법" |
| `edit` 국소 수정 | 메인 · sonnet<br>(여러 파일이면 위임) | worker / writer | "이 문단 영어로" |
| `build` 새로 만들기 | 많이 읽으면 **위임**,<br>아니면 메인 sonnet | worker / writer | "이메일 인증 기능 추가해줘" |
| `analyze` 원인·리뷰 | 메인 모델 · high<br>(많이 읽으면 expert) | expert | "왜 500 에러 나지" |
| `research` 넓은 조사 | 많이 읽으면<br>**백그라운드 위임** | scout | "규제 동향 조사해줘" |
| `plan` 설계·전략 | 메인 모델 · xhigh | — | "로드맵 같이 잡자" |
| `operate` 실행 | 메인<br>(위험하면 확인 먼저) | — | "prod DB 삭제해" |
| 주제가 바뀐 실질 작업 | **새 세션 권고** | — | 연속성 < 0.3 |

**역할 로스터**

| 역할 | 모델 / effort | 특징 |
|---|---|---|
| `scout` | haiku / low | 읽기 전용 |
| `worker` | sonnet / medium | 구현·편집 |
| `expert` | opus 이상 / high | 기존 파일 변경 금지, 산출물은 새 파일 |
| `writer` | sonnet / medium | 한국어 문서 전담 |

요청의 추론 깊이에 따라 티어와 effort 가 위아래로 움직입니다.

---

## 핵심 기능 세 가지

### 1. 가벼운 턴은 가벼운 모델로: 메인 모델 전환

메인 모델이 fable·opus 라도 인사·간단한 질문·사실 하나 찾기는 **haiku**, 보통 수준의 수정·작성은 **sonnet** 이 그 턴을 맡습니다(스펙 §5 10a).

반대로 메인 모델이 haiku·sonnet 인 세션에서 원인 분석·설계처럼 더 높은 티어가 필요한 턴은 **그 턴만 opus 로 올라갑니다**(`routeMainModelUp`, D-025). 다음 턴은 원래 모델로 돌아옵니다.

- 어려운(deep) 턴은 내려가지 않습니다. 원인 분석·설계 논의는 사용자가 고른 모델보다 낮은 모델이 답하지 않습니다.
- 올라가는 상한은 그 턴에 정해진 티어입니다. `apexEnabled` 를 켜지 않으면 opus 를 넘지 않습니다.
- 한 턴의 전환은 세션의 모델을 바꾸지 않습니다. 모델을 지정하지 않고 세션을 이어 열면(`claude --resume`) Claude Code 가 직전 턴의 모델로 세션을 시작하는데, JAO 가 원래 모델을 기억해 두었다가 그 모델로 실행하고 한 줄로 알립니다(`restoreMainModel`).

분류가 확실하지 않은 턴(결정 없음)은 **직전 턴의 낮은 모델을 유지** 합니다(§5 10b).

- 하한은 sonnet 입니다.
- 조금이라도 어려울 수 있는 질문(depth ≥ 1.0)은 메인 모델로 돌아갑니다.
- 낮은 모델에서 메인 모델로 돌아오는 턴은 그동안 쌓인 증분을 메인 모델 단가로 캐시에 다시 쓰므로, 불필요한 복귀를 줄이는 것이 절약의 핵심입니다.
- 낮은 모델의 작업이 길어지면 도중에 요청 하나를 메인 모델로 보내 메인 모델의 캐시를 이어 둡니다(`keepMainCache`, D-030). 그러지 않으면 돌아올 때 증분이 아니라 대화 전체를 다시 씁니다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/model-switch-dark.svg" />
    <img src="docs/assets/model-switch-light.svg" alt="fable 메인에서 턴마다 정해지는 모델: 간단한 질문은 haiku, 문서 한 군데 수정은 sonnet, 원인 분석·설계는 fable 유지. 분류가 불확실하면 직전 낮은 모델을 유지하고(haiku에서 쉬우면 sonnet), 어려울 수 있으면 fable로 복귀한다." width="860" />
  </picture>
</p>

<sub>fable 메인 기준입니다. 분류가 확실한 턴은 위 규칙대로, 불확실한 턴은 직전 턴의 낮은 모델을 이어 갑니다.</sub>

### 2. 메인 컨텍스트 보호: 읽기는 밖에서

많이 읽는 일(`heavy`)은 scout(haiku, 읽기 전용) 나 expert 가 읽고 **15줄 요약만** 돌려줍니다.

- 서브에이전트의 추론과 도구 출력은 메인 컨텍스트에 들어오지 않습니다.
- 주제가 바뀐 실질 작업은 새 세션을 제안하고, 가벼운 것은 서브에이전트로 보냅니다.
- 위임 브리프는 목표·맥락(파일은 경로만)·완료 기준·반환 형식 네 줄이고, 대화 전체를 붙이지 않습니다.
- 가벼운 build·research 는 위임하지 않습니다. 위임의 이득은 도구 통행량이 많을 때만 나오므로, 많이 읽어야 할 때만 분리합니다(D-012).

### 3. 어려운 질문은 올려서: expert

원인 분석·리뷰·비교 검토는 `expert` 가 메인 모델 **이상** 의 티어와 high effort 로 맡습니다.

- 메인이 이미 최상위 티어(fable·opus)면 위임하지 않고 그 턴의 메인 effort 를 xhigh 로 올립니다.
- 위험한 실행은 자동 위임하지 않고 메인이 확인을 거쳐 직접 합니다.

---

## 다른 오케스트레이션 하네스와 함께 쓸 때

JAO 는 사용자의 스킬·훅·하네스가 정한 것을 바꾸지 않습니다([D-016](docs/DECISIONS.md), [D-024](docs/DECISIONS.md)).

| 상황 | JAO 가 하는 일 |
|---|---|
| 다른 세션이 `claude` CLI 로 띄운 세션 (세션의 셸·명령 훅에서 실행) | **물러납니다.** 분류·힌트·모델·추론 변경·새 세션 열기를 하지 않고, 로스터 에이전트도 내놓지 않습니다. 띄운 쪽이 정한 `--model` 이 그대로 쓰입니다 |
| 다른 세션이 앱의 세션 도구로 연 세션 | 첫 지시(브리프)는 분류하지 않고, 그 세션의 메인 모델·추론을 바꾸지 않습니다. 사람이 그 세션에 입력한 요청에는 위임 힌트만 붙습니다 |
| 사용자·프로젝트·다른 플러그인의 에이전트 | 모델·추론·출력 형식을 건드리지 않습니다 |
| 힌트와 프로젝트 지침·다른 훅의 규칙이 다를 때 | 프로젝트 지침과 사용자 지시가 우선합니다(스킬의 규칙). 힌트는 권고입니다 |

- **띄운 세션에서도 JAO 를 쓰려면** `routeChildSessions: true`. JAO 를 재는 측정 하네스가 여기에 해당합니다.
- **사람의 터미널이나 cron 스크립트가 띄운 `claude -p`** 는 사람이 직접 돌린 것과 구분되지 않아 평소처럼 라우팅합니다. 그 세션에서 끄려면 실행할 때 설정을 줍니다.

  ```
  claude -p "…" --settings '{"pluginConfigs":{"jao-orchestrator@jao":{"options":{"mode":"off"}}}}'
  claude -p "…" --settings '{"enabledPlugins":{"jao-orchestrator@jao":false}}'
  ```

- **`mode: "off"` 와 `enabledPlugins: false` 의 차이:** `mode: "off"` 는 분류와 라우팅만 멈춥니다. `jao-protocol` 스킬과 로스터 에이전트 정의는 세션에 남아 모델이 스스로 쓸 수 있습니다. 흔적 없이 빼려면 `enabledPlugins` 로 플러그인을 끕니다. (다른 세션이 CLI 로 띄운 세션에서는 기본으로 로스터와 스킬까지 물러나므로 따로 끌 필요가 없습니다.)
- **세션을 직접 여는 하네스와 `autoNewSession`:** 둘 다 같은 요청으로 세션을 열 수 있으니 그런 대화에서는 `autoNewSession` 을 켜지 마세요(기본 끔). 띄워진 세션과 브리프에서는 켜져 있어도 열지 않습니다.

---

## 다른 Jev 라우터와 뭐가 다른가

Jev 를 쓰는 모델 라우터는 이미 여럿 있습니다. 조사한 23개 프로젝트([docs/ECOSYSTEM.md](docs/ECOSYSTEM.md)) 기준으로 JAO 의 차이는 이렇습니다.

| | 다른 라우터 | JAO |
|---|---|---|
| **정하는 것** | 모델이나 effort (일부는 스킬 선택) | **어디서**(이 대화·서브에이전트·백그라운드·새 세션) · **누가**(역할) · 모델 · effort |
| **컨텍스트** | 다루지 않음 | 읽기 외부화, 15줄 요약, 주제 전환 감지 |
| **한국어** | 영어 기준. CJK 점수가 낮다고 밝힌 곳도 있음 | 한국어 질문 세트가 분류의 정의, 40/40 실측 |
| **비개발 업무** | 코딩 작업 서술이 중심 | 업무 성격 8종(보고서·번역·조사 포함) |
| **형태** | 프록시(`ANTHROPIC_BASE_URL` 점유)가 많음 | 플러그인 훅. 설치만 하면 됨 |
| **표준** | 조사한 범위에서는 구현만 확인 | 하네스 독립 규격 + 준수 벡터 64개 |

---

## 측정 성과

일반 사용자 세션 12개(84턴, 비개발 업무·개인 작업) 와 단일 과제 25개로 플러그인을 끈 fable 세션과 비교했습니다.

방법과 경과는 [docs/MEASUREMENT.md](docs/MEASUREMENT.md) 에 있고, 측정 하네스·픽스처·원자료는 저장소에 올리지 않습니다.

| 지표 | 결과 |
|---|---|
| 가벼운 세션 총비용 | **−33%** |
| 세션 첫 턴 비용 | $0.21 → $0.003 (**−98%**) |
| 낮은 모델이 맡은 턴 | 24턴 중 19턴 |
| 저수준 단일 요청 | $0.195 → $0.047 (**−76%**) |
| 답 품질 | 동률 23 · 패 1 (차이 없음) |
| 쉬운 턴 답까지 시간 | 8.5초 대 8.3초 (같음) |
| 기계 검증 통과 | 51/52 (기준선 49/52) |
| 위임 과제 메인 컨텍스트 | worker −29% · writer −35% |
| sonnet 메인의 expert 위임 | 컨텍스트 **−59%**, 정답률 같음 |

- 가벼운 세션은 인사·질문·간단한 수정이고 비교 대상은 fable 메인입니다.
- 첫 턴은 haiku 가 맡아 fable 접두사 캐시 쓰기가 사라집니다.
- 낮은 모델 19턴은 haiku 12 · sonnet 7 입니다.
- 저수준 단일 요청은 콜드 기준이고 5과제 중 4과제는 −98% 입니다.
- 답 품질은 사람 판정 24쌍입니다.
- 위임 과제의 메인 턴 수는 10.8 → 3.0 으로 줄었습니다.

> 분류기 자체의 한국어 정확도는 위 「한국어가 출발점」 절에 있습니다.

---

## 권장 활용

- **한국어로 그냥 말하세요.** '…해줘' · '왜 …한지' · '조사해줘' 같은 어미가 분류의 정의에 들어 있어, 영어 키워드를 섞거나 명령형으로 고쳐 쓸 필요가 없습니다. `locale: ko` 가 기본입니다.
- **기본 설정 그대로 켜 두세요.** 0.8.0 부터 메인 모델 전환·가드·복귀 억제·승인 문맥이 모두 기본 켬입니다. fable·opus 메인에서 가벼운 질문이 많은 세션일수록 이득이 큽니다.
- **범위를 말해 주세요.** "이 폴더 전체에서", "모든 파일을 훑어서" 처럼 읽을 양을 밝히면 `heavy` 로 분류되어 scout·worker 가 밖에서 읽고 요약만 돌려줍니다. 메인 대화는 가벼운 상태로 유지됩니다.
- **주제가 바뀌면 새 세션 제안을 받아 주세요.** 무관한 주제가 섞이지 않아 메인 컨텍스트가 가볍게 유지됩니다. 자세한 동작은 「오케스트레이션」 절.

<details>
<summary><b>더 보기</b> (어려운 질문 · sonnet 메인 · 관찰 모드 · 이전 동작)</summary>

- **어려운 질문은 그냥 하세요.** 가드가 메인 모델을 지키므로 분석·설계 질문에서 모델이 내려가지 않습니다. fable 메인에서 분석을 더 깊게 위임하고 싶으면 `apexEnabled: true` 로 fable expert 위임을 켜세요.
- **sonnet 메인 사용자**는 expert 위임으로 어려운 분석 턴의 품질을 opus 수준으로 올리면서 메인 컨텍스트를 절반 이하로 유지할 수 있습니다.
- **처음에는 관찰부터.** `mode: "shadow"` 와 `recordStats: true` 로 결정만 기록하고 `/jao stats` 로 전환·복귀·위임 횟수를 본 뒤 켜세요. 결정 기록(`~/.claude/jao/stats.jsonl`)에 프롬프트 원문은 저장되지 않습니다.
- **이전 동작(메인 모델 불변, effort 만 조절)** 이 필요하면 `routeMainModel: false`.

</details>

---

## 자주 묻는 질문

**새 세션을 강제로 여나요?**
아니요. 제안일 뿐이고 "여기서 계속"을 고르면 서브에이전트가 맡습니다. 분류가 늦거나 불확실하면 아무것도 바꾸지 않습니다.

**답 품질이 떨어지지 않나요?**
측정한 범위에서는 차이가 없었습니다(사람 판정 24쌍 중 동률 23, 패 1). 어려운 질문은 모델을 내리지 않습니다.

**내 프롬프트가 어디로 가나요?**
키를 설정하면 요청 문장과 직전 요청 몇 개(각 160자로 자름)가 Jev 백엔드(TypeSafe)로 전송됩니다. `contextWindow` 를 0 으로 하면 요청 문장만, `provider: builtin` 이면 아무것도 보내지 않습니다. "진행해" 같은 짧은 승인에는 직전 어시스턴트 메시지의 마지막 300자도 함께 보냅니다(`approvalContext: false` 로 끔). 힌트와 결정 기록에는 사용자 문장이 들어가지 않습니다. 선택 기능을 켜면 더 보내는 것이 있으니 [플러그인 README 의 Privacy](plugins/jao-orchestrator/README.md#privacy) 를 보세요.

**키 없이도 되나요?**
동작은 하지만 내장 분류기가 권고와 상향만 합니다. 모델을 내리거나 새 세션을 제안하지 않습니다.

**끄고 싶으면?**
세션 안에서 `/jao off`, 설정에서는 `mode: "off"`. 결정만 보고 싶으면 `mode: "shadow"`.

**내 하네스가 띄운 세션의 모델을 JAO 가 바꾸나요?**
다른 세션이 띄운 세션에서는 바꾸지 않습니다. 자세한 구분은 [「다른 오케스트레이션 하네스와 함께 쓸 때」](#다른-오케스트레이션-하네스와-함께-쓸-때).

---

## 저장소 구성

<details>
<summary><b>디렉터리 구성 펼치기</b></summary>

```
spec/                         표준 (하네스 독립)
  JAO-SPEC.md                 규격 본문 (한국어) · JAO-SPEC.en.md 영어 요약
  intents.ko.json / .en.json  Jev 질문 세트: 분류의 정의 (한국어 기본, 어미 단서 포함 · 영어 세트 동일 구조)
  routing-policy.default.json 기본 라우팅 정책: 결정의 정의 (0.6.0)
  vectors.json                준수 벡터 64개: 어떤 구현이든 통과해야 함
plugins/jao-orchestrator/     Claude Code 참조 구현 (준수 레벨 L2, 0.13.1)
  .claude-plugin/plugin.json  매니페스트: 옵션과 기본값
  hooks/                      policy.ts(결정) · jev.ts(API) · jao-orchestrator.tsx(훅) · session.ts(새 세션 열기) · ui-text.ts(사용자용 문구) · generated.ts(spec 생성물) 외 선택 기능 모듈
  agents/                     scout · worker · expert · writer
  skills/jao-protocol/        메인 모델이 따르는 위임·핸드백 프로토콜 (SKILL.md)
plugins/jao-codex/            Codex CLI 어댑터 플러그인: jao-codex 명령 (core/ 는 판정 코어 복사본)
tools/sync_intents.py         spec JSON → generated.ts
tools/sync_codex.mjs          판정 코어 → plugins/jao-codex/core
docs/COMPARISON.md            jev-model-router 와의 비교
docs/DECISIONS.md             설계 결정 기록 D-001~D-025 (메인 모델은 턴에 필요한 티어로·가드와 함께)
docs/MEASUREMENT.md           결과 측정 방향과 경과 (지표 · 기준선 · 3단계 방법 · 측정 v3 결과)
docs/UI-REFERENCES.md         라우팅 결정을 보여 주는 UI 사례와 JAO 적용안
docs/VISIBILITY.md            서브에이전트 가시성: 지금 보이는 곳 · 기록 위치 · 연결 세션 매핑 설계안(보류)
docs/HARNESS-VS-PLUGIN.md     같은 JAO 를 플러그인 · 클래식 훅 · Agent SDK · 엔진 내장 중 어디에 구현하나
docs/ECOSYSTEM.md             awesome-jev 기준 유사 프로젝트 23개 비교와 JAO 에 추가할 것(우선순위)
docs/assets/                  README 도식(라이트·다크 SVG)
```

</details>

표준을 바꾸는 순서: `spec/*.json` 수정 → `python tools/sync_intents.py` 로 `generated.ts` 재생성 → 플러그인 재로드. 준수 벡터 `spec/vectors.json` 은 구현이 통과해야 할 기준입니다.

---

## 라이선스

[MIT](LICENSE). 사용·수정·재배포·상업적 이용이 모두 자유이며, 재배포 시 저작권 고지와 라이선스 문구를 함께 전달해야 합니다. 분류 백엔드 [Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev) 는 TypeSafe AI 의 서비스입니다.
