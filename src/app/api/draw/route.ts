/**
 * POST /api/draw
 * 題材の言葉から、Claude に「筆の軌跡」を考えてもらう。返すのは座標と筆圧の並びだけで、
 * 墨の質感はブラウザ側の筆の描画処理が付ける。
 *
 * 添付できるもの:
 * - 画像（images）: Claude が見て、題材の参考にする
 * - 曲の解析（music）: Claude は音を聞けないので、ブラウザで解析したテンポ・構成・強弱を文章で伝え、
 *   筆画ごとに曲の中で描き始める時刻（at）を決めてもらう
 *
 * 頼む先は Claude（既定）と OpenAI から選べる（provider）。指示と題材の伝え方は同じで、呼び出し方だけが違う。
 * 認証は ANTHROPIC_API_KEY（または `ant auth login` のプロファイル）と OPENAI_API_KEY を使う。
 */

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { clamp } from "@/lib/ink/math";
import { describeMusic, parseMusicAnalysis, type MusicAnalysis } from "@/lib/ink/music";
import {
  ASPECTS,
  ApiDrawingSchema,
  ApiMusicDrawingSchema,
  LIMITS,
  isAspect,
  normalizeDrawing,
  type Aspect,
  type Drawing,
} from "@/lib/ink/strokes";

// 構図を考える時間がかかるため、デプロイ先の実行時間の上限を延ばしておく
export const maxDuration = 300;

const CLAUDE_MODEL = "claude-opus-5-5";
/** OpenAI の複雑な推論向けの推奨モデル */
const OPENAI_MODEL = "gpt-6-astra";

export type Provider = "claude" | "openai";
const isProvider = (v: unknown): v is Provider => v === "claude" || v === "openai";

const SYSTEM = `あなたは水墨画家です。依頼された題材を、筆の軌跡として描いてください。

# 描き方の前提
- 出力するのは筆の通り道（制御点の座標と筆圧）だけです。墨のかすれ・にじみ・払いは筆の描画処理が自動で付けます。
- 1 つの stroke は、筆を紙に置いてから離すまでの一筆です。塗りつぶしはできないので、面は太い筆を寝かせた数本の線で表します。
- 制御点は Catmull-Rom 曲線で滑らかに結ばれます。直線なら 2〜4 点、緩い曲線なら 5〜12 点、円相のような一周の曲線でも 24 点ほどで十分です。1 本あたり ${LIMITS.pointsPerStroke} 点まで。
- 筆画は ${LIMITS.strokes} 本まで。水墨画らしく、少ない筆数で大胆に描くほど良い結果になります。多くても 25 本程度を目安にしてください。

# 美意識
- 余白を大切にしてください。紙の 6 割以上は白く残します。題材は中央に置かず、偏らせて間を作るのも良いです。
- 筆圧 p で太さが変わります。主役の線は 0.7〜1.0 で太く、添えの線や遠景は 0.2〜0.5 で細く。一筆の中で筆圧を変化させると生きた線になります。
- 遠景は dry で細く速く、近景や主役は wet で太くゆっくり描くと奥行きが出ます。
- 終筆は、葉先や枝先、水の流れなど抜ける線は harai、岩や幹の節など力を留める線は tome。

# 出力
- title と intent は日本語で書いてください。
- strokes は描く順に並べます。画家が実際に描く順（主役の太い線 → 添え → 点景）にしてください。`;

const IMAGE_GUIDE = `

# 添付画像
- 添付された画像を題材の参考にしてください。形をそのまま写すのではなく、水墨画として省略し、要の線だけを選んで描きます。
- 題材の言葉と画像の両方がある時は、言葉を優先し、画像は構図や形の手がかりにします。`;

const MUSIC_GUIDE = `

# 曲に合わせて描く
- 曲の骨組み（テンポ・構成・強弱）が添えられています。曲を聞きながら描くように、構図と筆の順番を曲に合わせてください。
- 各 stroke の at に、その筆を描き始める曲の中の時刻（秒）を入れます。at は描く順に増えるようにし、拍や小節の頭に置きます。
- 静かな区切りでは細く控えめな線や遠景を、強い区切りでは主役の太い線を置きます。盛り上がる所に向けて構図を組み立て、曲の終わり近くに締めの一筆を置きます。
- 強弱の移り変わりが大きく上がる所は、wet でゆっくり太く。細かく刻む所は fast で dry の短い線が合います。
- 筆画の数は曲の長さに合わせ、平均して 2〜4 小節に 1 本ほどを目安にします（${LIMITS.strokes} 本まで）。`;

/** 添付画像の上限 */
const IMAGE_LIMITS = { count: 3, base64Chars: 7_000_000 } as const;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];
interface InputImage {
  media_type: ImageType;
  data: string;
}

const parseImages = (v: unknown): InputImage[] | null => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > IMAGE_LIMITS.count) return null;
  const out: InputImage[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") return null;
    const { media_type, data } = item as Record<string, unknown>;
    if (!IMAGE_TYPES.includes(media_type as ImageType)) return null;
    if (typeof data !== "string" || !data || data.length > IMAGE_LIMITS.base64Chars || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      return null;
    }
    out.push({ media_type: media_type as ImageType, data });
  }
  return out;
};

const errorResponse = (status: number, message: string, detail?: string) =>
  Response.json(
    // 開発中だけ、API が返した詳しいエラー文も添える（原因を調べやすくする）
    { error: message, ...(detail && process.env.NODE_ENV !== "production" ? { detail } : {}) },
    { status },
  );

interface Input {
  provider: Provider;
  prompt: string;
  aspect: Aspect;
  minWidth: number;
  maxWidth: number;
  images: InputImage[];
  music: MusicAnalysis | null;
}

const parseBody = (body: unknown): Input | null => {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const images = parseImages(b.images);
  if (!images) return null;
  const music = b.music === undefined || b.music === null ? null : parseMusicAnalysis(b.music);
  if (b.music && !music) return null;
  const text = typeof b.prompt === "string" ? b.prompt.trim() : "";
  if (text.length > LIMITS.promptChars) return null;
  // 言葉が無くても、画像か曲を添えていれば、それを題材にする
  const prompt =
    text ||
    (images.length ? "添付した画像を題材に" : music ? "この曲から浮かぶ情景を" : "");
  if (!prompt) return null;
  const aspect = isAspect(b.aspect) ? b.aspect : "landscape";
  const minWidth = typeof b.minWidth === "number" && Number.isFinite(b.minWidth) ? clamp(b.minWidth, 0.4, 12) : 1.2;
  const maxWidth = typeof b.maxWidth === "number" && Number.isFinite(b.maxWidth) ? clamp(b.maxWidth, 6, 150) : 34;
  const provider = isProvider(b.provider) ? b.provider : "claude";
  return { provider, prompt, aspect, minWidth, maxWidth, images, music };
};

export async function POST(request: Request) {
  let input: ReturnType<typeof parseBody>;
  try {
    input = parseBody(await request.json());
  } catch {
    input = null;
  }
  if (!input) {
    return errorResponse(
      400,
      `題材を ${LIMITS.promptChars} 文字以内で入力するか、画像か曲を添えてください（画像は ${IMAGE_LIMITS.count} 枚まで）`,
    );
  }

  const { width, height } = ASPECTS[input.aspect];
  // 筆の太さを作品の座標に換算して伝える（描画側は短辺 900px で設定値どおりの太さになる）
  const unitPer900 = Math.min(width, height) / 900;
  const thin = Math.round(input.minWidth * unitPer900);
  const thick = Math.round(input.maxWidth * unitPer900);

  const userMessage = `題材: ${input.prompt}

紙の大きさ: 横 ${width} × 縦 ${height}（座標の単位。左上が原点、y は下向き）
筆の太さ: 穂先だけで約 ${Math.max(1, thin)}、筆の腹まで押すと約 ${thick}（同じ単位）${
    input.images.length ? `\n\n添付画像: ${input.images.length} 枚（上に添えています）` : ""
  }${input.music ? `\n\n# 曲の骨組み\n${describeMusic(input.music)}` : ""}`;

  const system = SYSTEM + (input.images.length ? IMAGE_GUIDE : "") + (input.music ? MUSIC_GUIDE : "");

  try {
    // 画面側で中止された時（ページを離れた・中止を押した）は、AI への呼び出しも止める
    const signal = request.signal;
    const result =
      input.provider === "openai"
        ? await drawWithOpenAI(input, system, userMessage, signal)
        : await drawWithClaude(input, system, userMessage, signal);
    if ("error" in result) return errorResponse(result.status, result.error);
    const drawing = normalizeDrawing(result.drawing, input.aspect);
    if (drawing.strokes.length === 0) {
      return errorResponse(502, "描ける線がありませんでした。もう一度試してください");
    }
    return Response.json({ drawing, aspect: input.aspect, model: result.model, provider: input.provider });
  } catch (err) {
    if (request.signal.aborted) return errorResponse(499, "中止しました");
    return input.provider === "openai" ? openAIError(err) : claudeError(err);
  }
}

type DrawResult = { drawing: Drawing; model: string } | { status: number; error: string };

const REFUSED: DrawResult = { status: 422, error: "この題材は描けませんでした。別の言葉で試してください" };
const TOO_LONG: DrawResult = { status: 502, error: "筆数が多すぎて描き切れませんでした。題材を簡潔にして試してください" };
const UNREADABLE: DrawResult = { status: 502, error: "AI の返答を軌跡として読み取れませんでした。もう一度試してください" };

/* ───────────── Claude ───────────── */

/**
 * 構図を考えて軌跡を書き切るまで数分かかることがあるので、どちらの AI も少しずつ受け取る（ストリーミング）。
 * 一度に受け取る呼び出しだと、返答が始まるまで何も届かず、Node の fetch が 300 秒で接続を切ってしまう
 * （UND_ERR_HEADERS_TIMEOUT）。再試行も 1 回までにして、失敗した時に長く待たせないようにする
 */
const MAX_RETRIES = 1;

const drawWithClaude = async (
  input: Input,
  system: string,
  userMessage: string,
  signal: AbortSignal,
): Promise<DrawResult> => {
  const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [
    ...input.images.map((img) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: img.media_type, data: img.data },
    })),
    { type: "text" as const, text: userMessage },
  ];
  const client = new Anthropic({ maxRetries: MAX_RETRIES });
  const request = {
    model: CLAUDE_MODEL,
    max_tokens: 20000,
    // 安全分類器が断った場合は、断りの種類に応じた別モデルで自動的にやり直す
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default" as const,
    system,
    messages: [{ role: "user" as const, content }],
  };
  // 曲がある時は、筆画ごとに描き始める時刻（at）を必ず返してもらう
  const response = input.music
    ? await client.beta.messages
        .stream(
          { ...request, output_config: { effort: "medium", format: betaZodOutputFormat(ApiMusicDrawingSchema) } },
          { signal },
        )
        .finalMessage()
    : await client.beta.messages
        .stream(
          { ...request, output_config: { effort: "medium", format: betaZodOutputFormat(ApiDrawingSchema) } },
          { signal },
        )
        .finalMessage();
  if (response.stop_reason === "refusal") return REFUSED;
  if (response.stop_reason === "max_tokens") return TOO_LONG;
  if (!response.parsed_output) return UNREADABLE;
  return { drawing: response.parsed_output as Drawing, model: response.model };
};

const claudeError = (err: unknown) => {
  if (err instanceof Anthropic.AuthenticationError) {
    return errorResponse(500, "Claude API の認証に失敗しました。ANTHROPIC_API_KEY を確認してください");
  }
  if (err instanceof Anthropic.RateLimitError) {
    return errorResponse(429, "混み合っています。少し待ってから試してください");
  }
  if (err instanceof Anthropic.APIConnectionError) {
    console.error("[api/draw]", err.message, err.cause);
    return errorResponse(502, "Claude API に接続できませんでした。通信が途中で切れた可能性があります");
  }
  if (err instanceof Anthropic.APIError) {
    console.error("[api/draw]", err.status, err.message);
    return errorResponse(502, "Claude API でエラーが起きました");
  }
  if (err instanceof Anthropic.AnthropicError) {
    // 認証情報が見つからない場合など、リクエスト前の失敗
    console.error("[api/draw]", err.message);
    return errorResponse(500, "Claude API を呼び出せませんでした。ANTHROPIC_API_KEY を設定してください");
  }
  // 認証情報がどこにも無い時は SDK の型付きエラーではなく素の Error になる
  if (err instanceof Error && /authentication method/i.test(err.message)) {
    return errorResponse(500, "Claude API の認証情報がありません。ANTHROPIC_API_KEY を設定してください");
  }
  console.error("[api/draw]", err);
  return errorResponse(500, "描画の準備中にエラーが起きました");
};

/* ───────────── OpenAI ───────────── */

const drawWithOpenAI = async (
  input: Input,
  system: string,
  userMessage: string,
  signal: AbortSignal,
): Promise<DrawResult> => {
  const client = new OpenAI({ maxRetries: MAX_RETRIES });
  const content = [
    ...input.images.map((img) => ({
      type: "input_image" as const,
      image_url: `data:${img.media_type};base64,${img.data}`,
      detail: "auto" as const,
    })),
    { type: "input_text" as const, text: userMessage },
  ];
  const request = {
    model: OPENAI_MODEL,
    max_output_tokens: 20000,
    reasoning: { effort: "medium" as const },
    input: [
      { role: "system" as const, content: system },
      { role: "user" as const, content },
    ],
  };
  // 曲がある時は、筆画ごとに描き始める時刻（at）を必ず返してもらう
  const response = input.music
    ? await client.responses
        .stream({ ...request, text: { format: zodTextFormat(ApiMusicDrawingSchema, "drawing") } }, { signal })
        .finalResponse()
    : await client.responses
        .stream({ ...request, text: { format: zodTextFormat(ApiDrawingSchema, "drawing") } }, { signal })
        .finalResponse();
  if (response.status === "incomplete") {
    return response.incomplete_details?.reason === "content_filter" ? REFUSED : TOO_LONG;
  }
  const refused = response.output.some(
    (o) => o.type === "message" && o.content.some((c) => c.type === "refusal"),
  );
  if (refused) return REFUSED;
  if (!response.output_parsed) return UNREADABLE;
  return { drawing: response.output_parsed as Drawing, model: response.model };
};

const openAIError = (err: unknown) => {
  if (err instanceof OpenAI.AuthenticationError) {
    return errorResponse(500, "OpenAI API の認証に失敗しました。OPENAI_API_KEY を確認してください");
  }
  if (err instanceof OpenAI.RateLimitError) {
    // 残高や利用枠が無い時も 429 になる。待っても直らないので見分けて伝える
    if (err.code === "insufficient_quota" || err.code === "credit_balance_exhausted" || /no credits/i.test(err.message)) {
      return errorResponse(
        402,
        "OpenAI の利用枠（残高）がありません。OpenAI のダッシュボードで支払い設定やクレジットを確認してください",
      );
    }
    console.error("[api/draw:openai]", err.code, err.message);
    return errorResponse(429, "OpenAI が混み合っています。少し待ってから試してください", `${err.code ?? ""} ${err.message}`);
  }
  if (err instanceof OpenAI.APIConnectionError) {
    console.error("[api/draw:openai]", err.message, err.cause);
    return errorResponse(502, "OpenAI API に接続できませんでした。通信が途中で切れた可能性があります");
  }
  if (err instanceof OpenAI.APIError) {
    console.error("[api/draw:openai]", err.status, err.message);
    return errorResponse(502, `OpenAI API でエラーが起きました（${err.status ?? "?"}）`, err.message);
  }
  // キーが無い時は、リクエスト前に OpenAIError になる
  if (err instanceof OpenAI.OpenAIError) {
    console.error("[api/draw:openai]", err.message);
    return errorResponse(500, "OpenAI API を呼び出せませんでした。OPENAI_API_KEY を設定してください");
  }
  console.error("[api/draw:openai]", err);
  return errorResponse(500, "描画の準備中にエラーが起きました");
};
