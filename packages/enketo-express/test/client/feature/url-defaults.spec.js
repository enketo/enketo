import {
    getValidatedDefaults,
    prepareInstance,
} from '../../../public/js/src/enketo-webform';

const MODEL = `<model>
  <instance>
    <myform id="myform">
      <name/>
      <age/>
      <email/>
      <respondent>
        <first_name/>
        <last_name/>
      </respondent>
      <meta><instanceID/></meta>
    </myform>
  </instance>
</model>`;

describe('URL defaults (getValidatedDefaults)', () => {
    it('includes a valid leaf node path', () => {
        const result = getValidatedDefaults(MODEL, { '/myform/name': 'Alice' });

        expect(result).to.deep.equal({ '/myform/name': 'Alice' });
    });

    it('returns an empty object when defaults is empty', () => {
        expect(getValidatedDefaults(MODEL, {})).to.deep.equal({});
    });

    it('includes multiple valid paths', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/name': 'Bob',
            '/myform/age': '30',
        });

        expect(result).to.deep.equal({
            '/myform/name': 'Bob',
            '/myform/age': '30',
        });
    });

    it('excludes a path targeting the primary instance root', () => {
        const result = getValidatedDefaults(MODEL, { '/myform': 'injected' });

        expect(result).to.deep.equal({});
    });

    it('excludes a path targeting an attribute of the primary instance root', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/@id': 'injected',
        });

        expect(result).to.deep.equal({});
    });

    it('excludes attribute paths while keeping valid sibling paths', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/name': 'Alice',
            '/myform/name/@someattr': 'injected',
        });

        expect(result).to.deep.equal({ '/myform/name': 'Alice' });
    });

    it('includes a field whose name matches a protected meta field name but is outside meta', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/email': 'test@example.com',
        });

        expect(result).to.deep.equal({ '/myform/email': 'test@example.com' });
    });

    it('excludes a path targeting a protected meta field', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/name': 'Alice',
            '/myform/meta/instanceID': 'fixed-uuid',
        });

        expect(result).to.deep.equal({ '/myform/name': 'Alice' });
    });

    it('includes a field nested inside a group', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/respondent/first_name': 'Alice',
        });

        expect(result).to.deep.equal({
            '/myform/respondent/first_name': 'Alice',
        });
    });

    it('excludes a path targeting a group element', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/respondent': 'injected',
        });

        expect(result).to.deep.equal({});
    });

    it('excludes paths outside the primary instance while keeping valid ones', () => {
        const result = getValidatedDefaults(MODEL, {
            '/myform/name': 'Alice',
            '/other/field': 'injected',
        });

        expect(result).to.deep.equal({ '/myform/name': 'Alice' });
    });
});

describe('URL defaults (prepareInstance)', () => {
    const REPEAT_MODEL = `<model>
  <instance>
    <myform id="myform">
      <name/>
      <person><age/></person>
      <person><age/></person>
      <meta><instanceID/></meta>
    </myform>
  </instance>
</model>`;

    it('returns no instance without defaults', () => {
        expect(prepareInstance(MODEL, {})).to.deep.equal({
            instanceStr: null,
            prefilledPaths: [],
        });
    });

    it('returns the instance and the path of a default', () => {
        const result = prepareInstance(MODEL, { '/myform/name': 'Alice' });

        expect(result.instanceStr).to.contain('<name>Alice</name>');
        expect(result.prefilledPaths).to.deep.equal(['/myform/name']);
    });

    it('returns a path that does not depend on the value', () => {
        const result = prepareInstance(MODEL, {
            "/myform/name[.='']": 'Alice',
        });

        expect(result.instanceStr).to.contain('<name>Alice</name>');
        expect(result.prefilledPaths).to.deep.equal(['/myform/name']);
    });

    it('returns the position of a repeat', () => {
        const result = prepareInstance(REPEAT_MODEL, {
            '/myform/person[2]/age': '30',
        });

        expect(result.instanceStr).to.contain('<age>30</age>');
        expect(result.prefilledPaths).to.deep.equal(['/myform/person[2]/age']);
    });

    it('returns no instance if the path matches several nodes', () => {
        expect(
            prepareInstance(REPEAT_MODEL, { '/myform/person/age': '30' })
        ).to.deep.equal({ instanceStr: null, prefilledPaths: [] });
    });

    it('ignores a path that matches several nodes if there are other defaults', () => {
        const result = prepareInstance(REPEAT_MODEL, {
            '/myform/name': 'Alice',
            '/myform/person/age': '30',
        });

        expect(result.instanceStr).to.contain('<name>Alice</name>');
        expect(result.instanceStr).not.to.contain('30');
        expect(result.prefilledPaths).to.deep.equal(['/myform/name']);
    });
});
