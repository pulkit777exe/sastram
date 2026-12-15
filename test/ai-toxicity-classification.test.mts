import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';

// Contract: classifyToxicity throws on AI failure/unparseable output (never a
// sentinel score); MLClassifier catches throws as degraded REVIEW.
async function expectClassifyThrows(fn: () => Promise<number>): Promise<Error> {
  try {
    await fn();
  } catch (error) {
    expect(error).to.be.instanceOf(Error);
    return error as Error;
  }
  throw new Error('expected classifyToxicity to throw');
}

describe('AI Service — classifyToxicity', { timeout: 10000 }, function () {

  afterEach(function () {
    vi.restoreAllMocks();
  });

  describe('GeminiService — classifyToxicity parsing', function () {
    async function makeGeminiService() {
      const { GeminiService } = (await import('@/lib/ai')) as unknown as {
        GeminiService: new () => { ai: { models: { generateContent: Mock } }; classifyToxicity: (text: string) => Promise<number> };
      };
      const service = new GeminiService();
      service.ai = {
        models: {
          generateContent: vi.fn(),
        },
      };
      return { service, stub: service.ai.models.generateContent };
    }

    it('parses valid JSON toxicity response', async function () {
      const { service, stub } = await makeGeminiService();
      stub.mockResolvedValue({
        text: '{"toxicity": 0.85}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Hate speech content');
      expect(score).to.equal(0.85);
    });

    it('clamps score > 1 to 1', async function () {
      const { service, stub } = await makeGeminiService();
      stub.mockResolvedValue({
        text: '{"toxicity": 1.5}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Toxic content');
      expect(score).to.equal(1);
    });

    it('clamps negative score to 0', async function () {
      const { service, stub } = await makeGeminiService();
      stub.mockResolvedValue({
        text: '{"toxicity": -0.5}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Safe content');
      expect(score).to.equal(0);
    });

    it('throws when AI call fails', async function () {
      const { service, stub } = await makeGeminiService();
      stub.mockRejectedValue(new Error('API error'));

      const error = await expectClassifyThrows(() => service.classifyToxicity('Any content'));
      expect(error.message).to.equal('API error');
    });

    it('throws when response has no toxicity field', async function () {
      const { service, stub } = await makeGeminiService();
      stub.mockResolvedValue({
        text: '{"result": "safe"}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const error = await expectClassifyThrows(() => service.classifyToxicity('Content'));
      expect(error.message).to.equal('unparseable-toxicity-response');
    });
  });

  describe('OpenAIService — classifyToxicity parsing', function () {
    let fetchStub: Mock;

    beforeEach(function () {
      fetchStub = vi.spyOn(globalThis, 'fetch');
    });

    function mockOpenAIResponse(body: string) {
      fetchStub.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [{ message: { content: body } }],
        }),
      } as unknown as Response);
    }

    it('parses valid JSON toxicity response', async function () {
      const { OpenAIService } = await import('@/lib/ai');
      const service = new OpenAIService('test-key');
      mockOpenAIResponse('{"toxicity": 0.72}');

      const score = await service.classifyToxicity('Mildly toxic content');
      expect(score).to.equal(0.72);
    });

    it('clamps score > 1 to 1', async function () {
      const { OpenAIService } = await import('@/lib/ai');
      const service = new OpenAIService('test-key');
      mockOpenAIResponse('{"toxicity": 99}');

      const score = await service.classifyToxicity('Extreme content');
      expect(score).to.equal(1);
    });

    it('throws when AI call fails', async function () {
      const { OpenAIService } = await import('@/lib/ai');
      const service = new OpenAIService('test-key');
      fetchStub.mockRejectedValue(new Error('API timeout'));

      const error = await expectClassifyThrows(() => service.classifyToxicity('Any content'));
      expect(error.message).to.equal('API timeout');
    });

    it('throws when response has no toxicity field', async function () {
      const { OpenAIService } = await import('@/lib/ai');
      const service = new OpenAIService('test-key');
      mockOpenAIResponse('{"error": "invalid"}');

      const error = await expectClassifyThrows(() => service.classifyToxicity('Content'));
      expect(error.message).to.equal('unparseable-toxicity-response');
    });
  });

  describe('NoOpAIService — classifyToxicity', function () {
    it('throws ai-not-configured', async function () {
      const { NoOpAIService } = await import('@/lib/ai/noop');
      const service = new NoOpAIService();

      const error = await expectClassifyThrows(() => service.classifyToxicity('Content'));
      expect(error.message).to.equal('ai-not-configured');
    });
  });
});
