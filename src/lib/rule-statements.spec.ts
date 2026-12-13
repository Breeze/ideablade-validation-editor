import { describe, expect, it } from 'vitest';

import tempHireMetadata from '../../samples/temphire.validation.metadata.json';
import type { MetadataDoc, RuleItem } from './doc';
import { boundText, buildRulesReport, conditionText, describeModel, describeRule, humanize, modelNoun } from './rule-statements';
import { renderRulesHtml, sentenceWithCondition } from './rules-html';

const subject = (property: string, extra: { kind?: 'date' | 'number' | 'text'; displayOf?: (p: string) => string } = {}) => ({
  text: (extra.displayOf ?? humanize)(property),
  modelType: 'Employee',
  property,
  displayOf: extra.displayOf ?? humanize,
  kind: extra.kind,
});
const rule = (entry: RuleItem, property = 'amount', extra = {}) => describeRule(entry, subject(property, extra));

describe('rule statements: words', () => {
  it('turns names into words', () => {
    expect(humanize('dateOfBirth')).toBe('Date of birth');
    expect(humanize('zipcode')).toBe('Zipcode');
    expect(humanize('employeeID')).toBe('Employee ID');
    expect(modelNoun('StaffingResource')).toBe('staffing resource');
  });

  it('reads range bounds', () => {
    expect(boundText(0)).toBe('0');
    expect(boundText('today')).toBe('today');
    expect(boundText('today-123y')).toBe('123 years before today');
    expect(boundText('now-18y')).toBe('18 years ago');
    expect(boundText('now-20')).toBe('20 years ago');
    expect(boundText('today+30d')).toBe('30 days after today');
    expect(boundText('now+1h')).toBe('1 hour from now');
    expect(boundText('year')).toBe('the current year');
    expect(boundText('year+1')).toBe('next year');
    expect(boundText('2020-01-01')).toBe('2020-01-01');
  });

  it('reads simple conditions, and gives up on the rest', () => {
    expect(conditionText("model.country === 'US'")).toBe("Country is 'US'");
    expect(conditionText('!model.isTerminated')).toBe('Is terminated is not set');
    expect(conditionText('model.endDate != null && model.amount > 0')).toBe('End date is set and Amount is more than 0');
    expect(conditionText('!(model.a == 1 || model.b == 2)')).toBe('A is not 1 and B is not 2');
    expect(conditionText('isServer')).toBe('it is checked on the server');
    expect(conditionText('model.kind === "x"', (p) => (p === 'kind' ? 'Type of work' : p))).toBe("Type of work is 'x'");
    expect(conditionText("store('Address').some(a => a.id === model.id)")).toBeUndefined();
    expect(conditionText('model.a + 1 > 2')).toBeUndefined();
    expect(conditionText('model.a > -5')).toBe('A is more than -5');
  });

  it('reads dates plus or minus a duration', () => {
    expect(conditionText('model.dateOfBirth + 18y <= model.hireDate')).toBe('Hire date is on or after Date of birth plus 18 years');
    expect(conditionText('model.hireDate < model.startDate - 1M')).toBe('Hire date is before Start date minus 1 month');
    expect(conditionText('!(model.endDate > model.startDate + 1_000d)')).toBe('End date is on or before Start date plus 1000 days');
    expect(conditionText('value >= model.dueDate - 2w && isClient')).toBe('the value is on or after Due date minus 2 weeks and it is checked in the browser');
    expect(conditionText('model.dateOfBirth + 18y')).toBeUndefined();
    expect(conditionText('model.dateOfBirth + 18y == null')).toBeUndefined();
    expect(conditionText('model.a + 1.5d > model.b')).toBeUndefined();
  });
});

describe('rule statements: built-in validators', () => {
  it('required, with its settings', () => {
    expect(rule('required', 'firstName').sentence).toBe('First name must be given.');
    expect(rule({ validator: 'required', context: { trim: true } }, 'firstName').sentence).toBe('First name must be given, and not be only spaces.');
    expect(rule({ validator: 'required', context: { allowEmptyString: true } }, 'note').sentence).toBe('Note must be given (empty text counts as given).');
  });

  it('range: numbers and dates', () => {
    expect(rule({ validator: 'range', context: { minValue: 0 } }).sentence).toBe('Amount must be at least 0.');
    expect(rule({ validator: 'range', context: { maxValue: 100, exclusive: true } }).sentence).toBe('Amount must be less than 100.');
    expect(rule({ validator: 'range', context: { minValue: 0, maxValue: 999999.99 } }).sentence).toBe('Amount must be between 0 and 999999.99.');
    expect(rule({ validator: 'range', context: { minValue: 'today-123y', maxValue: 'today' } }, 'dateOfBirth').sentence).toBe(
      'Date of birth must be on or after 123 years before today and on or before today.',
    );
    expect(rule({ validator: 'dateRange', context: { maxValue: 'now-18y' } }, 'dateOfBirth').sentence).toBe('Date of birth must be on or before 18 years ago.');
  });

  it('compare: dates read as before / after', () => {
    const displayOf = (p: string) => (p === 'startDate' ? 'Start date' : humanize(p));
    expect(rule({ validator: 'compare', context: { other: 'startDate', op: '>=' } }, 'endDate', { displayOf }).sentence).toBe('End date must be on or after Start date.');
    expect(rule({ validator: 'compare', context: { other: 'minimum', op: '<=' } }, 'maximum', { kind: 'number' }).sentence).toBe('Maximum must be at most Minimum.');
    expect(rule({ validator: 'compare', context: { other: 'password', op: '==' } }, 'confirmation').sentence).toBe('Confirmation must be the same as Password.');
  });

  it('lengths, formats and lists', () => {
    expect(rule({ validator: 'maxLength', context: { maxLength: 50 } }, 'city').sentence).toBe('City must be at most 50 characters long.');
    expect(rule('zipCode', 'zipcode').sentence).toBe('Zipcode must be a U.S. ZIP code, such as 98101 or 98101-1234.');
    expect(rule({ validator: 'numeric', context: { allowDecimals: true } }).sentence).toBe('Amount must be a number (not negative, without leading zeros).');
    expect(rule({ validator: 'validValues', context: { values: ['S', 'M', 'L'] } }, 'size').sentence).toBe("Size must be one of 'S', 'M' or 'L'.");
    expect(rule({ validator: 'invalidValues', context: { values: ['/^Z/i', 'X'] } }, 'code').sentence).toBe("Code must not be text matching /^Z/i or 'X'.");
    expect(rule({ validator: 'unique', context: { ignoreCase: true } }, 'email').sentence).toBe('Email must be unique: no two employees may have the same email (ignoring upper and lower case).');
  });

  it('pattern: the pattern, read step by step', () => {
    const s = rule({ validator: 'pattern', context: { expression: '^\\d{3}$', flags: 'i' } }, 'areaCode');
    expect(s.sentence).toBe('Area code must match the pattern below, ignoring upper and lower case.');
    expect(s.code).toBe('^\\d{3}$');
    expect(s.steps?.map((x) => x.raw)).toEqual(['^', '\\d{3}', '$']);
    expect(rule({ validator: 'pattern', context: { expression: '(' } }, 'x').sentence).toMatch(/doesn't parse/);
  });
});

describe('rule statements: messages, keys, groups and conditions', () => {
  it('fills in the message and computes the error key', () => {
    const s = rule({ validator: 'range', id: 'MIN', context: { minValue: 0, messageTemplate: '%displayName% must be at least %minValueText%' } });
    expect(s.message).toBe('Amount must be at least 0');
    expect(s.key).toBe('range_amount');
    expect(s.id).toBe('MIN');
    expect(rule('email', 'email').message).toBe('Email is not a valid email address');
    expect(rule('zipCode').message).toBeUndefined(); // the validator's own
  });

  it('groups and conditions', () => {
    const model = describeModel('Order', {
      properties: {
        quantity: { rules: [{ group: 'submit', rules: ['required'] }] },
        state: { rules: [{ validator: 'required', condition: "model.country === 'US'" }] },
      },
    });
    const [quantity, state] = model.properties;
    expect(quantity.rules[0]).toMatchObject({ group: 'submit', key: 'required_submit_quantity' });
    expect(sentenceWithCondition(state.rules[0])).toBe("State must be given, only if Country is 'US'.");
  });

  it('expressions: the comment, else the message, and the code', () => {
    const withComment = rule({ validator: 'expression', $comment: 'The end comes after the start', context: { expression: 'model.end > model.start' } });
    expect(withComment).toMatchObject({ sentence: 'The end comes after the start.', code: 'model.end > model.start', opaque: true, comment: undefined });
    const withMessage = rule({ validator: 'expression', context: { expression: 'x', messageTemplate: "'%displayName%' is required" } }, 'stateId');
    expect(withMessage.sentence).toBe("'State ID' is required.");
    expect(rule({ validator: 'expression', context: { expression: 'x' } }).sentence).toBe('Amount must meet the expression below.');
  });

  it('a built-in validator on the whole model is not described as if it were on a property', () => {
    const model = describeModel('Employee', { rules: [{ validator: 'compare', context: { other: 'startDate', op: '>=' } }] });
    expect(model.rules[0]).toMatchObject({ sentence: "An employee must pass the check 'compare'.", opaque: true, key: 'compare' });
  });

  it("the application's own validators", () => {
    const s = describeRule('even', subject('count'), { validators: [{ name: 'even', description: 'Even numbers only. From app.ts.', settings: [], origin: 'app.ts' }] });
    expect(s.sentence).toBe("Count must pass the application's own check 'even'.");
    expect(s.comment?.[0]).toContain('Even numbers only');
  });

  it('shorthands, from, extends and model-level rules', () => {
    const model = describeModel('Employee', {
      extends: 'Person',
      condition: '!model.isTerminated',
      rules: [{ validator: 'expression', id: 'END_AFTER_START', propertyNames: ['startDate', 'endDate'], context: { expression: 'a', messageTemplate: 'End date must be after start date' } }],
      properties: {
        firstName: { displayName: 'First name', required: true, maxLength: 50 },
        surname: { from: 'Person.lastName' },
        startDate: { displayName: 'Start date' },
      },
    });
    expect(model.extendsText).toBe('Everything that applies to a person (Person) also applies to an employee.');
    expect(model.condition?.text).toBe('Is terminated is not set');
    expect(model.rules[0]).toMatchObject({ key: 'expression_END_AFTER_START', propertyNames: ['Start date', 'End date'] });
    expect(model.properties[0].rules.map((r) => [r.sentence, r.key])).toEqual([
      ['First name must be given.', 'required_firstName'],
      ['First name must be at most 50 characters long.', 'maxLength_firstName'],
    ]);
    expect(model.properties[1].fromText).toContain('Last name on a person (Person.lastName)');
  });
});

describe('rules report', () => {
  const temphire = tempHireMetadata as unknown as MetadataDoc;

  it('merges the maps, showing each model type once, under the first map that has it', () => {
    const client: MetadataDoc = { global: { rules: ['breeze'] }, Address: { properties: { city: { required: true } } }, ResourceName: { properties: { firstName: { from: 'StaffingResource' } } } };
    const report = buildRulesReport([{ label: 'server.json', doc: temphire }, { label: 'client.ts › clientMetadata', doc: client }]);
    expect(report.maps[0].models.map((m) => m.name)).toContain('Address');
    expect(report.maps[1].models.map((m) => m.name)).toEqual(['ResourceName']);
    const address = report.maps[0].models.find((m) => m.name === 'Address')!;
    expect(address.alsoIn).toEqual(['client.ts › clientMetadata']);
    expect(address.properties.map((p) => p.name)).toEqual(['stateId', 'zipcode', 'city']);
    expect(report.global.sources).toEqual(['server.json', 'client.ts › clientMetadata']);
    expect(report.global.rules.map((r) => r.validator)).toEqual(['breeze', 'breeze']);
  });

  it('shows the display names properties inherit, from any map', () => {
    const names: MetadataDoc = {
      Person: { properties: { firstName: { displayName: 'Given name' }, lastName: { displayName: 'Family name' } } },
    };
    const client: MetadataDoc = {
      PersonName: {
        properties: {
          firstName: { from: 'Person', required: true },
          surname: { from: 'Person.lastName' },
          lastName: { from: 'Person', displayName: 'Surname' },
          nickName: { from: 'Person' },
        },
      },
      Signature: { properties: { name: { from: 'PersonName.surname' } } },
      Employee: { extends: 'Person', properties: { firstName: { maxLength: 20 } } },
      Badge: { properties: { firstName: { from: 'Employee' }, lastName: { from: 'Employee' } } },
      Loop: { properties: { a: { from: 'Loop.b' }, b: { from: 'Loop.a' } } },
    };
    const models = buildRulesReport([{ label: 'client', doc: client }, { label: 'names', doc: names }]).maps.flatMap((m) => m.models);
    const shown = (type: string) => models.find((m) => m.name === type)!.properties.map((p) => p.displayName);
    expect(shown('PersonName')).toEqual(['Given name', 'Family name', 'Surname', undefined]);
    expect(shown('Signature')).toEqual(['Family name']);
    expect(shown('Employee')).toEqual(['Given name']);
    expect(shown('Badge')).toEqual(['Given name', 'Family name']);
    expect(shown('Loop')).toEqual([undefined, undefined]);
    const [firstName] = models.find((m) => m.name === 'PersonName')!.properties;
    expect(firstName.rules[0]).toMatchObject({ sentence: 'Given name must be given.', message: 'Given name is required' });
    expect(firstName.fromText).toContain('the rules of Given name on a person (Person.firstName)');
  });

  it("TempHire's rules", () => {
    const report = buildRulesReport([{ label: 'validation.metadata.json', doc: temphire }]);
    const resource = report.maps[0].models.find((m) => m.name === 'StaffingResource')!;
    expect(resource.rules[0].sentence).toBe('A staffing resource must have at least one address.');
    expect(resource.rules[0].code).toContain("store('Address')");
    expect(resource.rules[2].propertyNames).toEqual(['Date of birth', 'Hire date']);
    const dob = resource.properties.find((p) => p.name === 'dateOfBirth')!;
    expect(dob.rules[1]).toMatchObject({
      sentence: 'Date of birth must be on or after 123 years before today and on or before today.',
      key: 'range_dateOfBirth',
      id: 'PLAUSIBLE_DATE_OF_BIRTH',
      message: "'Date of birth' can't be in the future or more than 123 years ago",
    });
    expect(report.maps[0].comment?.length).toBeGreaterThan(0);
  });

  it('renders a complete, escaped HTML page with a page break before each map', () => {
    const doc: MetadataDoc = { Thing: { properties: { name: { rules: [{ validator: 'expression', context: { expression: 'a < b && "<script>"' } }] } } } };
    const html = renderRulesHtml(buildRulesReport([{ label: 'a.json', doc }, { label: 'b.json', doc: { Other: {} } }]), { date: 'today' });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).not.toContain('<script>');
    expect(html).toContain('a &lt; b &amp;&amp; &quot;&lt;script&gt;&quot;');
    expect(html.match(/<div class="map">/g)?.length).toBe(2);
    expect(html).toContain('.map { break-before: page');
    expect(html).toContain('.model { break-inside: avoid');
  });
});
