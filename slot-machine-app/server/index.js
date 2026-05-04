import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import OpenAI from 'openai';
import { ProxyAgent, setGlobalDispatcher, fetch as undiciFetch } from 'undici';

const app = express();
const PORT = process.env.PORT || 3000;
const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1';
const OPENAI_VISION_MODEL = process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini';
const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY;
const proxyDispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;
if (proxyUrl) {
  setGlobalDispatcher(proxyDispatcher);
  console.log('HTTP proxy enabled for outbound API calls.');
}

app.use(cors({ origin: true }));
app.use(express.json({ limit: '5mb' }));

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      fetch: (url, init) =>
        undiciFetch(url, {
          ...init,
          ...(proxyDispatcher ? { dispatcher: proxyDispatcher } : {}),
        }),
    })
  : null;
const openaiDirect = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

function isConnectionError(err) {
  const msg = (err?.message || '').toLowerCase();
  const cause = (err?.cause?.message || '').toLowerCase();
  return (
    msg.includes('connection error') ||
    msg.includes('fetch failed') ||
    msg.includes('timed out') ||
    msg.includes('econnreset') ||
    msg.includes('enotfound') ||
    cause.includes('connection error') ||
    cause.includes('fetch failed') ||
    cause.includes('timed out') ||
    cause.includes('econnreset') ||
    cause.includes('enotfound')
  );
}

async function callOpenAIWithNetworkFallback(run) {
  if (!openai && !openaiDirect) return null;
  if (openai) {
    try {
      return await run(openai);
    } catch (err) {
      if (!openaiDirect || !isConnectionError(err)) throw err;
      console.warn('OpenAI proxy route failed, retrying direct connection...');
    }
  }
  return openaiDirect ? run(openaiDirect) : null;
}

/** Build image prompt from reel stops: [vibe, hero, interaction, twist, prize] */
function buildImagePrompt(reelStops) {
  const [vibe, hero, interaction, twist, prize] = reelStops.map((s) => s?.trim() || '');
  return `${vibe} style, high quality digital art: ${hero} ${interaction} ${twist} ${prize}. Detailed, well-lit, single scene.`;
}

/** Map similarity score 0–100 to bet multiplier. Multiplier starts at 49%+. */
function scoreToMultiplier(score) {
  if (score >= 85) return 5;
  if (score >= 70) return 3;
  if (score >= 55) return 2;
  if (score >= 49) return 1;
  return 0;
}

/** Build prompt for user's expectation image. */
function buildUserImagePrompt(expectationText) {
  const t = (expectationText || '').trim();
  if (!t) return null;
  return `High quality digital art: ${t}. Detailed, well-lit, single scene.`;
}

function escapeXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toBase64Utf8(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

function makeLocalFallbackImageBase64(title, subtitle) {
  const safeTitle = escapeXml(title);
  const safeSubtitle = escapeXml(subtitle);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2a0a1a"/>
      <stop offset="100%" stop-color="#3d1533"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#bg)"/>
  <rect x="40" y="40" width="944" height="944" rx="24" fill="none" stroke="#d4a84b" stroke-width="6"/>
  <text x="512" y="450" text-anchor="middle" fill="#f4e4a6" font-size="56" font-family="Arial, Helvetica, sans-serif" font-weight="700">${safeTitle}</text>
  <text x="512" y="530" text-anchor="middle" fill="#fffef5" font-size="28" font-family="Arial, Helvetica, sans-serif">${safeSubtitle}</text>
</svg>`;
  return toBase64Utf8(svg);
}

async function generateImageFromPrompt(prompt) {
  if (!openai && !openaiDirect) return null;
  const resp = await callOpenAIWithNetworkFallback((client) =>
    client.images.generate({
      model: OPENAI_IMAGE_MODEL,
      prompt,
      size: '1024x1024',
    })
  );
  const first = resp?.data?.[0];
  let imageBytes = first?.b64_json || null;
  let mimeType = 'image/png';
  if (!imageBytes && first?.url) {
    const imgResp = await fetch(first.url);
    if (imgResp.ok) {
      const ab = await imgResp.arrayBuffer();
      imageBytes = Buffer.from(ab).toString('base64');
      mimeType = (imgResp.headers.get('content-type') || 'image/png').split(';')[0];
    }
  }
  if (!imageBytes) return null;
  return { imageBytes, mimeType };
}

function extractJsonObject(text) {
  const source = String(text || '');
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Compare two images (0–100) and return similarities bullets. */
async function compareTwoImages(reelImageBase64, reelMimeType, userImageBase64, userMimeType) {
  if ((!openai && !openaiDirect) || !reelImageBase64 || !userImageBase64) return { score: 50, similarities: [] };
  const response = await callOpenAIWithNetworkFallback((client) =>
    client.responses.create({
      model: OPENAI_VISION_MODEL,
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text:
                'Compare Image A (from reels) and Image B (from the user description). ' +
                'Return strict JSON only with keys: score (0-100 integer), similarities (array of 3-5 short strings).',
            },
            {
              type: 'input_image',
              image_url: `data:${reelMimeType || 'image/png'};base64,${reelImageBase64}`,
            },
            {
              type: 'input_image',
              image_url: `data:${userMimeType || 'image/png'};base64,${userImageBase64}`,
            },
          ],
        },
      ],
    })
  );
  const text = response.output_text || '';
  const parsed = extractJsonObject(text);
  const score = Number.isFinite(Number(parsed?.score)) ? Number(parsed.score) : 50;
  const similarities = Array.isArray(parsed?.similarities) ? parsed.similarities.filter(Boolean).map(String) : [];
  return {
    score: Math.min(100, Math.max(0, score)),
    similarities: similarities.length ? similarities : ['Comparison completed; see match score above.'],
  };
}

/** Score one image vs text description (0–100). Used when user image is not generated. */
async function scoreImageVsText(imageBase64, mimeType, expectationText) {
  if ((!openai && !openaiDirect) || !expectationText.trim() || !imageBase64) return 50;
  const response = await callOpenAIWithNetworkFallback((client) =>
    client.responses.create({
      model: OPENAI_VISION_MODEL,
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text:
                `The user expected: "${expectationText.trim()}". ` +
                'Reply with JSON only: {"score": <integer 0-100>}',
            },
            {
              type: 'input_image',
              image_url: `data:${mimeType || 'image/png'};base64,${imageBase64}`,
            },
          ],
        },
      ],
    })
  );
  const parsed = extractJsonObject(response.output_text || '');
  const num = Number(parsed?.score);
  return Math.min(100, Math.max(0, Number.isNaN(num) ? 0 : num));
}

/** POST /api/check-win
 * Body: { reelStops: string[], expectationText: string, betAmount: number }
 * Returns: reel image, user image (from description), similarityScore, similarities[], winAmount
 */
app.post('/api/check-win', async (req, res) => {
  try {
    const body = req.body || {};
    const reelStops = Array.isArray(body.reelStops) ? body.reelStops : [];
    const betAmount = Number(body.betAmount) || 0;
    const rawText = body.expectationText ?? body.expectation ?? body.expectation_text ?? '';
    const expectationText = typeof rawText === 'string' ? rawText.trim() : String(rawText || '').trim();

    if (expectationText.length > 0) {
      console.log('[check-win] expectationText length:', expectationText.length, 'preview:', expectationText.slice(0, 80) + (expectationText.length > 80 ? '...' : ''));
    } else {
      console.log('[check-win] no expectationText. Body keys:', Object.keys(body).join(', '), 'Content-Type:', req.get('content-type'));
    }

    if (!Array.isArray(reelStops) || reelStops.length < 5) {
      return res.status(400).json({
        error: 'reelStops must be an array of 5 strings (vibe, hero, interaction, twist, prize).',
      });
    }

    const prompt = buildImagePrompt(reelStops);
    let imageBase64 = null;
    let userImageBase64 = null;
    let imageMimeType = null;
    let userImageMimeType = null;
    let similarityScore = 0;
    let similarities = [];
    let billingLimitReached = false;
    let userImageError = null;

    try {
      // 1) Generate reel image
      const reelImg = await generateImageFromPrompt(prompt);
      if (reelImg) {
        imageBase64 = reelImg.imageBytes;
        imageMimeType = reelImg.mimeType;
      }

      // 2) Generate user image from description
      const userPrompt = buildUserImagePrompt(expectationText);
      if (userPrompt) {
        try {
          console.log('[check-win] generating user image for description length:', expectationText.length);
          const userImg = await generateImageFromPrompt(userPrompt);
          if (userImg) {
            userImageBase64 = userImg.imageBytes;
            userImageMimeType = userImg.mimeType;
            console.log('[check-win] user image generated (base64 length:', userImageBase64.length, ')');
          }
        } catch (userErr) {
          const errMsg = userErr?.message || String(userErr);
          console.warn('User description image failed:', errMsg);
          userImageError = errMsg.slice(0, 120);
          similarities.push('Image from your description could not be generated (API or content limit).');
        }
      } else {
        userImageError = 'No description provided';
        similarities.push('No description provided, using local fallback image.');
      }

      // 3) Score and comparison
      if (imageBase64 && userImageBase64) {
        const compare = await compareTwoImages(imageBase64, imageMimeType, userImageBase64, userImageMimeType);
        similarityScore = compare.score;
        similarities = compare.similarities?.length ? compare.similarities : similarities;
      } else if (imageBase64 && expectationText.trim()) {
        similarityScore = await scoreImageVsText(imageBase64, imageMimeType, expectationText);
        if (!similarities.length) similarities = ['Only reel image generated; score is vs your text.'];
      } else if (!similarities.length) {
        similarityScore = 50;
        similarities = expectationText.trim() ? ['Could not generate both images.'] : ['No description provided.'];
      }
    } catch (apiErr) {
      const msg = apiErr?.message ? String(apiErr.message) : String(apiErr);
      const code = apiErr?.code ? String(apiErr.code) : '';
      const status = apiErr?.status ? String(apiErr.status) : '';
      const lower = msg.toLowerCase();
      const isQuota =
        lower.includes('quota') ||
        lower.includes('rate limit') ||
        lower.includes('billing') ||
        lower.includes('insufficient_quota');
      if (isQuota) {
        billingLimitReached = true;
        console.warn('OpenAI quota/billing limit reached; using mock result.');
        similarityScore = Math.floor(Math.random() * 40) + 30;
        similarities = ['Billing limit reached; score is simulated.'];
      } else {
        console.warn('Image API unavailable, using local fallback images:', msg, code ? `code=${code}` : '', status ? `status=${status}` : '');
        similarities = ['Image API unavailable; local fallback images were used.'];
      }
    }
    if (!openai && !openaiDirect) {
      similarityScore = Math.floor(Math.random() * 40) + 30;
      similarities = ['No OPENAI_API_KEY set; score is simulated.'];
    }

    // Final safety net: always return both images so UI can render results.
    if (!imageBase64) {
      imageBase64 = makeLocalFallbackImageBase64('From Reels', reelStops.join(' | '));
      imageMimeType = 'image/svg+xml';
    }
    if (!userImageBase64) {
      const fallbackText = expectationText || 'No description provided';
      userImageBase64 = makeLocalFallbackImageBase64('From Description', fallbackText);
      userImageMimeType = 'image/svg+xml';
    }

    const multiplier = scoreToMultiplier(similarityScore);
    const winAmount = Math.round(betAmount * multiplier * 100) / 100;

    res.json({
      prompt,
      imageBase64: imageBase64 || undefined,
      userImageBase64: userImageBase64 || undefined,
      imageMimeType: imageMimeType || undefined,
      userImageMimeType: userImageMimeType || undefined,
      similarityScore,
      similarities,
      winAmount,
      billingLimitReached: billingLimitReached || undefined,
      userImageError: userImageError || undefined,
    });
  } catch (err) {
    console.error('check-win error:', err);
    res.status(500).json({
      error: err.message || 'Failed to generate image or compute similarity.',
      similarityScore: 0,
      similarities: [],
      winAmount: 0,
    });
  }
});

app.listen(PORT, () => {
  console.log(`slot.AI backend running at http://localhost:${PORT}`);
  if (!openai) console.log('No OPENAI_API_KEY set: using mock similarity scores.');
});
