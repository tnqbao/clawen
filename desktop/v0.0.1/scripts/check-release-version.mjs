import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const json = path => JSON.parse(read(path));
const version = json('package.json').version;
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Invalid release version in package.json');
}

const lock = json('package-lock.json');
const metadata = {
    'package-lock.json': lock.version,
    'package-lock.json root package': lock.packages[''].version,
    'wails.json productVersion': json('wails.json').info.productVersion,
    'main.go appVersion': read('main.go').match(/^const appVersion = "([^"]+)"$/m)?.[1],
    'src/version.ts APP_VERSION': read('src/version.ts').match(/^export const APP_VERSION = '([^']+)';$/m)?.[1],
    'packaging/control Version': read('packaging/control').match(/^Version: (\S+)$/m)?.[1],
};

for (const [source, value] of Object.entries(metadata)) {
    if (value !== version) throw new Error(source + ' does not match package.json (' + version + ')');
}

console.log(version);
