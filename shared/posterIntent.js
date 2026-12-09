const APPRECIATION_WORDS = /(?:thank\s*(?:you|everyone)|thanks|gratitude|appreciat(?:ion|e)|supporters?|participants?|gathering|celebration|ថ្លែងអំណរគុណ|អរគុណ|ដឹងគុណ|អ្នកចូលរួម|អ្នកគាំទ្រ|កម្មវិធី)/iu;
const REPLACE_SCENE_WORDS = /(?:replace|instead|rather than|different scene|new scene|change (?:the )?(?:scene|subject|people|setting)|(?:show|make it about) (?:the )?(?:participants|supporters|gathering|event)|remove (?:the )?(?:person|people|coffee|cafe)|not (?:a |the )?(?:coffee|cafe|product)|ប្ដូរ(?:ទាំង|រូប|ឈុត|ផ្ទៃ|មនុស្ស)|ជំនួស|កុំ(?:យក|បង្ហាញ)|លុប(?:មនុស្ស|កាហ្វេ)|បង្ហាញ(?:អ្នកចូលរួម|កម្មវិធី))/iu;

export const isAppreciationPoster = (brief = '') => APPRECIATION_WORDS.test(String(brief));

export const imageEditScopeForPrompt = (prompt = '', requestedScope = '') => {
  if (requestedScope === 'scene' || requestedScope === 'detail') return requestedScope;
  return REPLACE_SCENE_WORDS.test(String(prompt)) ? 'scene' : 'detail';
};
