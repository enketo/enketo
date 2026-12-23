import i18next from 'i18next';
import { parseTranslations } from '../../public/js/src/module/translator';

describe('Translator', () => {
    describe('parsing a translation file', () => {
        it('turns arrays of only empty strings into an empty string', () => {
            const json = JSON.stringify({
                alert: { msg: ['', '', ''], heading: 'Titre' },
                blank: [' ', ''],
            });

            expect(parseTranslations(json)).to.deep.equal({
                alert: { msg: '', heading: 'Titre' },
                blank: '',
            });
        });

        it('keeps arrays with any text', () => {
            const translations = { msg: ['Un', '', 'Trois'] };

            expect(
                parseTranslations(JSON.stringify(translations))
            ).to.deep.equal(translations);
        });

        it('makes untranslated multi-line strings fall back to English', async () => {
            const instance = i18next.createInstance();

            await instance.init({
                lng: 'fr',
                fallbackLng: 'en',
                returnEmptyString: false,
                joinArrays: '\n',
                resources: {
                    en: { translation: { msg: ['One', 'Two'] } },
                    fr: { translation: parseTranslations('{"msg":["",""]}') },
                },
            });

            expect(instance.t('msg')).to.equal('One\nTwo');
        });
    });
});
