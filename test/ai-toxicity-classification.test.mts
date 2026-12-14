import { expect } from 'chai';
import sinon from 'sinon';
import { TOXICITY_PARSE_FAILURE_SCORE } from '@/lib/ai/helpers';

describe('AI Service — classifyToxicity', function () {
  this.timeout(10000);

  afterEach(function () {
    sinon.restore();
  });

  describe('GeminiService — classifyToxicity parsing', function () {
    function makeGeminiService() {
      const { GeminiService } = require('@/lib/ai') as {
        GeminiService: new () => { ai: { models: { generateContent: sinon.SinonStub } }; classifyToxicity: (text: string) => Promise<number> };
      };
      const service = new GeminiService();
      service.ai = {
        models: {
          generateContent: sinon.stub(),
        },
      };
      return { service, stub: service.ai.models.generateContent };
    }

    it('parses valid JSON toxicity response', async function () {
      const { service, stub } = makeGeminiService();
      stub.resolves({
        text: '{"toxicity": 0.85}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Hate speech content');
      expect(score).to.equal(0.85);
    });

    it('clamps score > 1 to 1', async function () {
      const { service, stub } = makeGeminiService();
      stub.resolves({
        text: '{"toxicity": 1.5}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Toxic content');
      expect(score).to.equal(1);
    });

    it('clamps negative score to 0', async function () {
      const { service, stub } = makeGeminiService();
      stub.resolves({
        text: '{"toxicity": -0.5}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Safe content');
      expect(score).to.equal(0);
    });

    // Failure/unparseable => REVIEW-equivalent sentinel (0.7), never silent ALLOW (0).
    it('returns the failure sentinel when AI call fails', async function () {
      const { service, stub } = makeGeminiService();
      stub.rejects(new Error('API error'));

      const score = await service.classifyToxicity('Any content');
      expect(score).to.equal(TOXICITY_PARSE_FAILURE_SCORE);
    });

    it('returns the failure sentinel when response has no toxicity field', async function () {
      const { service, stub } = makeGeminiService();
      stub.resolves({
        text: '{"result": "safe"}',
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      });

      const score = await service.classifyToxicity('Content');
      expect(score).to.equal(TOXICITY_PARSE_FAILURE_SCORE);
    });
  });

  describe('OpenAIService — classifyToxicity parsing', function () {
    let fetchStub: sinon.SinonStub;

    beforeEach(function () {
      fetchStub = sinon.stub(globalThis, 'fetch');
    });

    function mockOpenAIResponse(body: string) {
      fetchStub.resolves({
        ok: true,
        json: sinon.stub().resolves({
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

    // Failure/unparseable => REVIEW-equivalent sentinel (0.7), never silent ALLOW (0).
    it('returns the failure sentinel when AI call fails', async function () {
      const { OpenAIService } = await import('@/lib/ai');
      const service = new OpenAIService('test-key');
      fetchStub.rejects(new Error('API timeout'));

      const score = await service.classifyToxicity('Any content');
      expect(score).to.equal(TOXICITY_PARSE_FAILURE_SCORE);
    });

    it('returns the failure sentinel when response has no toxicity field', async function () {
      const { OpenAIService } = await import('@/lib/ai');
      const service = new OpenAIService('test-key');
      mockOpenAIResponse('{"error": "invalid"}');

      const score = await service.classifyToxicity('Content');
      expect(score).to.equal(TOXICITY_PARSE_FAILURE_SCORE);
    });
  });
});
