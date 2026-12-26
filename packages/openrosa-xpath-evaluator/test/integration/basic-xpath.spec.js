const {
    assertBoolean,
    assertFalse,
    assertTrue,
    initDoc,
} = require('./helpers');

describe('basic xpath', () => {
    for (const path of ['child:: order', 'group/ order', 'group / order']) {
        it(`keeps the node test in ${path} with its path`, () => {
            initDoc(
                '<root><item><order>2</order><group><order>2</order></group></item></root>'
            );
            assertTrue(`/root/item[${path}=2]`);
        });
    }

    it('keeps a node name separate from a following operator', () => {
        initDoc('<root><item><order>2</order><class>abc</class></item></root>');
        assertTrue('/root/item[2=order and contains(class, "b")]');
        assertFalse('/root/item[2=order and contains(class, "z")]');
    });

    for (const [expression, expected] of [
        ['false() and order = 2', false],
        ['true() or order = 2', true],
        ['false() and or-flag = 2', false],
        ['0 and /explode or 1', true],
        ['0 and order or 1', true],
    ]) {
        it(`handles short-circuiting in ${expression}`, () => {
            initDoc('<der>2</der>');
            assertBoolean(expression, expected);
        });
    }

    for (const name of ['order', 'android', 'division', 'model']) {
        it(`recognizes ${name} as a node name in predicates`, () => {
            initDoc(`<root><item><${name}>2</${name}></item></root>`);
            assertTrue(`/root/item[${name}=2]`);
            assertFalse(`/root/item[1=${name}]`);
        });
    }

    describe('comparing node values', () => {
        describe('to integer values', () => {
            it('should support equality operator', () => {
                assertTrue(1, '/simple/xpath/to/node = 1');
            });
            it('should support inequality operator', () => {
                assertFalse(1, '/simple/xpath/to/node != 1');
            });
            it('should support comparators', () => {
                assertFalse(1, '/simple/xpath/to/node < 1');
                assertFalse(1, '/simple/xpath/to/node > 1');
                assertTrue(1, '/simple/xpath/to/node <= 1');
                assertTrue(1, '/simple/xpath/to/node >= 1');
            });
        });
        describe('to string values', () => {
            it('should support equality operator', () => {
                assertTrue(1, '/simple/xpath/to/node = "1"');
            });
            it('should support inequality operator', () => {
                assertFalse(1, '/simple/xpath/to/node != "1"');
            });
        });
    });
});
