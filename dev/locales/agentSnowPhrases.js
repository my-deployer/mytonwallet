const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { readLangPackYaml } = require('./langPackSources');

// The phrases with which the user brings snow to an Agent chat and takes it away, by their keys in the lang packs
const PHRASE_KEYS = {
  start: '$agent_snow_start',
  stop: '$agent_snow_stop',
};

/**
 * The Agent's snow phrases in every language of the lang packs in `dir`, as JSON. A chat recognizes a phrase in any of
 * them, whatever the app's language, while the app loads the lang pack of its own language alone.
 */
function buildAgentSnowPhrases(dir) {
  const packs = fs.readdirSync(dir)
    .filter((fileName) => fileName.endsWith('.yaml'))
    .sort()
    .map((fileName) => yaml.load(readLangPackYaml(dir, path.basename(fileName, '.yaml'))));
  const phrases = Object.fromEntries(Object.entries(PHRASE_KEYS).map(([phrase, key]) => {
    const texts = packs.map((pack) => pack[key]).filter((text) => typeof text === 'string');
    return [phrase, [...new Set(texts)]];
  }));

  return JSON.stringify(phrases, undefined, 2);
}

function writeAgentSnowPhrases(dir, targetFile) {
  fs.writeFileSync(targetFile, buildAgentSnowPhrases(dir), 'utf-8');
}

module.exports = { writeAgentSnowPhrases };
