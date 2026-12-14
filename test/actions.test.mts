import { describe, it } from 'mocha';
import { expect } from 'chai';
import { z } from 'zod';
import { createServerAction, withValidation } from '@/lib/utils/server-action';
import { actionSuccess } from '@/lib/utils/server-action';

describe('Server Action Framework (real implementation)', () => {
  describe('createServerAction', () => {
    it('should return data on successful execution', async () => {
      const action = createServerAction(
        { schema: z.object({ name: z.string(), age: z.number().int().positive().optional() }), actionName: 'testAction' },
        async (args) => actionSuccess({ name: args.name, age: args.age ?? null })
      );

      const result = await action({ name: 'Alice', age: 30 });
      expect(result.error).to.be.null;
      expect(result.data).to.deep.equal({ name: 'Alice', age: 30 });
    });

    it('should return VALIDATION_ERROR on invalid input', async () => {
      const action = createServerAction(
        { schema: z.object({ name: z.string().min(1) }), actionName: 'testAction' },
        async () => actionSuccess(null)
      );

      const result = await action({ name: '' });
      expect(result.errorCode).to.equal('VALIDATION_ERROR');
      expect(result.data).to.be.null;
      // Legacy generic message is preserved for existing consumers.
      expect(result.error).to.equal('Invalid input');
    });

    it('should populate fieldErrors keyed by field on invalid input', async () => {
      const action = createServerAction(
        {
          schema: z.object({ name: z.string().min(1), age: z.number().int().positive() }),
          actionName: 'testAction',
        },
        async () => actionSuccess(null)
      );

      const result = await action({ name: '', age: -1 });
      expect(result.errorCode).to.equal('VALIDATION_ERROR');
      expect(result.error).to.equal('Invalid input');
      expect(result.fieldErrors).to.have.keys(['name', 'age']);
      expect(result.fieldErrors?.name).to.have.lengthOf(1);
      expect(result.fieldErrors?.name?.[0]).to.be.a('string').and.not.empty;
      expect(result.fieldErrors?.age).to.have.lengthOf(1);
      expect(result.fieldErrors?.age?.[0]).to.be.a('string').and.not.empty;
    });

    it('should key nested fieldErrors by dotted path', async () => {
      const action = createServerAction(
        { schema: z.object({ address: z.object({ city: z.string().min(1) }) }), actionName: 'testAction' },
        async () => actionSuccess(null)
      );

      const result = await action({ address: { city: '' } });
      expect(result.errorCode).to.equal('VALIDATION_ERROR');
      expect(result.fieldErrors).to.have.keys(['address.city']);
      expect(result.fieldErrors?.['address.city']?.[0]).to.be.a('string').and.not.empty;
    });

    it('should group root-level issues under _root', async () => {
      const action = createServerAction(
        { schema: z.string().min(5), actionName: 'testAction' },
        async () => actionSuccess(null)
      );

      const result = await action('ab');
      expect(result.errorCode).to.equal('VALIDATION_ERROR');
      expect(result.fieldErrors).to.have.keys(['_root']);
      expect(result.fieldErrors?._root?.[0]).to.be.a('string').and.not.empty;
    });

    it('should leave fieldErrors unset on valid payload (unchanged shape)', async () => {
      const action = createServerAction(
        { schema: z.object({ name: z.string().min(1) }), actionName: 'testAction' },
        async (args) => actionSuccess({ name: args.name })
      );

      const result = await action({ name: 'Alice' });
      expect(result.ok).to.be.true;
      expect(result.error).to.be.null;
      expect(result.errorCode).to.be.null;
      expect(result.fieldErrors).to.be.undefined;
      expect(result.data).to.deep.equal({ name: 'Alice' });
    });

    it('should leave fieldErrors unset on handler failure', async () => {
      const action = createServerAction(
        { schema: z.object({ name: z.string() }), actionName: 'testAction' },
        async () => { throw new Error('db failure'); }
      );

      const result = await action({ name: 'Alice' });
      expect(result.errorCode).to.equal('INTERNAL_ERROR');
      expect(result.fieldErrors).to.be.undefined;
    });

    it('should return INTERNAL_ERROR when handler throws', async () => {
      const action = createServerAction(
        { schema: z.object({ name: z.string() }), actionName: 'testAction' },
        async () => { throw new Error('db failure'); }
      );

      const result = await action({ name: 'Alice' });
      expect(result.errorCode).to.equal('INTERNAL_ERROR');
      expect(result.data).to.be.null;
    });

    it('should accept schema optionals gracefully', async () => {
      const action = createServerAction(
        { schema: z.object({ name: z.string(), age: z.number().int().positive().optional() }), actionName: 'testAction' },
        async (args) => actionSuccess({ name: args.name, age: args.age ?? null })
      );

      const result = await action({ name: 'Charlie' });
      expect(result.error).to.be.null;
      expect(result.data).to.deep.equal({ name: 'Charlie', age: null });
    });
  });

  describe('withValidation', () => {
    it('should validate input and return data on success', async () => {
      const action = withValidation(
        z.object({ name: z.string().min(1) }),
        'testAction',
        async (args) => actionSuccess({ name: args.name })
      );

      const result = await action({ name: 'Bob' });
      expect(result.error).to.be.null;
      expect(result.data).to.deep.equal({ name: 'Bob' });
    });

    it('should return error on invalid input', async () => {
      const action = withValidation(
        z.object({ name: z.string().min(1) }),
        'testAction',
        async () => actionSuccess(null)
      );

      const result = await action({ name: '' });
      expect(result.error).to.not.be.null;
      expect(result.data).to.be.null;
    });

    it('should populate fieldErrors on invalid input', async () => {
      const action = withValidation(
        z.object({ name: z.string().min(1) }),
        'testAction',
        async () => actionSuccess(null)
      );

      const result = await action({ name: '' });
      expect(result.error).to.equal('Invalid input');
      expect(result.errorCode).to.equal('VALIDATION_ERROR');
      expect(result.fieldErrors).to.have.keys(['name']);
      expect(result.fieldErrors?.name?.[0]).to.be.a('string').and.not.empty;
    });

    it('should catch handler errors and return error response', async () => {
      const action = withValidation(
        z.object({ name: z.string() }),
        'testAction',
        async () => { throw new Error('db failure'); }
      );

      const result = await action({ name: 'Alice' });
      expect(result.error).to.not.be.null;
      expect(result.data).to.be.null;
    });
  });
});
