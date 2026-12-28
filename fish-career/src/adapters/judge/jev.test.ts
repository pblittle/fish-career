import { describe, expect, it } from 'vitest';
import { DIMENSIONS, questionsFor } from '../../domain/rubric.js';
import { callJev, JevJudge, JudgeResponseError, validateAnswers } from './jev.js';

const fullAnswers = (): Record<string, unknown> => ({
  hard_blocker: { noul: 0 },
  ...Object.fromEntries(DIMENSIONS.map((d) => [d.id, { score: 2, confidence: 0.8 }])),
});

describe('validateAnswers', () => {
  it('accepts a complete answer set with extra fields', () => {
    const answers = validateAnswers({
      ...fullAnswers(),
      skills: { score: 2, confidence: 0.8, legend: { 2: 'most' }, probabilities: { 2: 0.8 } },
    });
    expect(answers.skills?.score).toBe(2);
  });

  it('rejects a missing dimension instead of silently scoring it zero', () => {
    const partial = fullAnswers() as Record<string, unknown>;
    delete partial.location;
    expect(() => validateAnswers(partial)).toThrow(JudgeResponseError);
    expect(() => validateAnswers(partial)).toThrow(/location/);
  });

  it('rejects a non-finite score', () => {
    const answers = fullAnswers();
    answers.skills = { score: Number.POSITIVE_INFINITY, confidence: 0.8 };
    expect(() => validateAnswers(answers)).toThrow(/skills/);
  });

  it('rejects a score past the last rung of its ladder', () => {
    // Every dimension has four criteria, so 3 is the last rung.
    const answers = fullAnswers();
    answers.skills = { score: 4, confidence: 0.8 };
    expect(() => validateAnswers(answers)).toThrow(/skills/);
  });

  it('rejects a negative score', () => {
    const answers = fullAnswers();
    answers.comp = { score: -1, confidence: 0.8 };
    expect(() => validateAnswers(answers)).toThrow(/comp/);
  });

  it('rejects a confidence outside 0..1', () => {
    const answers = fullAnswers();
    answers.skills = { score: 2, confidence: 3 };
    expect(() => validateAnswers(answers)).toThrow(/confidence/);
  });

  it('rejects a missing hard blocker', () => {
    const answers = fullAnswers();
    delete answers.hard_blocker;
    expect(() => validateAnswers(answers)).toThrow(/hard_blocker/);
  });
});

describe("a profile with a don't want list", () => {
  const asked = questionsFor("## Don't want\n- Frequent travel");

  it('rejects an answer set that skips a line of the list, naming no profile text', () => {
    expect(() => validateAnswers(fullAnswers(), asked)).toThrow(/dont_want_1/);
    expect(() => validateAnswers(fullAnswers(), asked)).not.toThrow(/travel/);
    const full = { ...fullAnswers(), dont_want_1: { noul: 0.7 } };
    expect(validateAnswers(full, asked).dont_want_1?.noul).toBe(0.7);
    expect(() => validateAnswers({ ...full, dont_want_1: { noul: 1.2 } }, asked)).toThrow(
      /dont_want_1/,
    );
  });

  it('sends the questions it is given, and holds the answer to them', async () => {
    let sent: { questions?: unknown } = {};
    let answers = { ...fullAnswers(), dont_want_1: { noul: 0.7 } } as Record<string, unknown>;
    const judge = new JevJudge({
      fetchImpl: (async (_url: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body));
        return { ok: true, status: 200, json: async () => ({ answers }) } as unknown as Response;
      }) as unknown as typeof fetch,
    });
    await judge.ask('state', asked);
    expect(sent.questions).toEqual(asked);
    answers = fullAnswers();
    await expect(judge.ask('state', asked)).rejects.toThrow(/dont_want_1/);
  });
});

describe('callJev', () => {
  const answers = fullAnswers();
  const resp = (status: number, extra: Record<string, unknown> = {}) =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({ answers, usage: { input_tokens: 7, output_tokens: 3 }, ...extra }),
      text: async () => `status ${status}`,
    }) as unknown as Awaited<ReturnType<typeof fetch>>;

  it('returns answers, usage and latency on success', async () => {
    const call = await callJev('state', {
      fetchImpl: (async () => resp(200)) as typeof fetch,
      retryBaseMs: 1,
    });
    expect(call.answers.hard_blocker.noul).toBe(0);
    expect(call.inputTokens).toBe(7);
    expect(call.outputTokens).toBe(3);
    expect(call.latencyMs).toBeGreaterThanOrEqual(0);
    expect(call.model).toBe('jev-latest');
  });

  it('records the versioned model the response names, not the alias it asked for', async () => {
    const call = await callJev('state', {
      fetchImpl: (async () => resp(200, { model: 'jev-1.14.0' })) as typeof fetch,
      retryBaseMs: 1,
    });
    expect(call.model).toBe('jev-1.14.0');
  });

  it.each([[42], ['']])(
    'records the name it asked for when the response model is %j',
    async (model) => {
      const call = await callJev('state', {
        fetchImpl: (async () => resp(200, { model })) as typeof fetch,
        retryBaseMs: 1,
      });
      expect(call.model).toBe('jev-latest');
    },
  );

  it('retries a 5xx and succeeds on the second attempt', async () => {
    let n = 0;
    await callJev('state', {
      fetchImpl: (async () => {
        n += 1;
        return resp(n === 1 ? 500 : 200);
      }) as typeof fetch,
      retryBaseMs: 1,
    });
    expect(n).toBe(2);
  });

  it('retries a dropped connection and succeeds', async () => {
    let n = 0;
    await callJev('state', {
      fetchImpl: (async () => {
        n += 1;
        if (n === 1) throw new Error('ECONNRESET');
        return resp(200);
      }) as typeof fetch,
      retryBaseMs: 1,
    });
    expect(n).toBe(2);
  });

  it('gives up after three attempts on a persistent 429', async () => {
    let n = 0;
    await expect(
      callJev('state', {
        fetchImpl: (async () => {
          n += 1;
          return resp(429);
        }) as typeof fetch,
        retryBaseMs: 1,
      }),
    ).rejects.toThrow(/429/);
    expect(n).toBe(3);
  });

  it('does not retry a 400: the request is wrong, not the moment', async () => {
    let n = 0;
    await expect(
      callJev('state', {
        fetchImpl: (async () => {
          n += 1;
          return resp(400);
        }) as typeof fetch,
        retryBaseMs: 1,
      }),
    ).rejects.toThrow(/400/);
    expect(n).toBe(1);
  });

  it('fails the call when the response does not validate', async () => {
    const bad = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ answers: { hard_blocker: { noul: 0 } } }),
      text: async () => '',
    })) as unknown as typeof fetch;
    await expect(callJev('state', { fetchImpl: bad, retryBaseMs: 1 })).rejects.toThrow(
      /validation/,
    );
  });
});
