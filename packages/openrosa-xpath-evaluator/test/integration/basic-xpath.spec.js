const { assertFalse, assertTrue, initDoc } = require('./helpers');

describe('basic xpath', () => {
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
