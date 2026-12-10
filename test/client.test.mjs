/**
 * Loads the browser half outside a browser.
 *
 * `client.js` is a module-loader payload, not an ES module: it calls
 * `window.__ModuleLoader__.load` with a factory that pulls React out of the
 * host's module table. The harness fakes that table, a minimal DOM, and a
 * recording plugin context, so the registration surface and the injected
 * stylesheet can be checked without a running DSH.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8');

/** Run client.js in a sandbox and return its registered module and style tag. */
function loadClient() {
	let registration;
	const styleTag = { dataset: {}, textContent: '' };
	const document = {
		createElement: () => styleTag,
		head: { appendChild() {}, removeChild() {} },
		addEventListener() {},
		removeEventListener() {},
	};
	const React = {
		createElement: (type, props, ...children) => ({ type, props, children }),
	};
	const sandbox = {
		window: { __ModuleLoader__: { load: (value) => { registration = value; } }, crypto: {} },
		document,
		Node: class Node {},
		console,
		Date,
		Math,
		Promise,
		Set,
		Map,
		Number,
		String,
		Object,
		Array,
		JSON,
		Error,
		setTimeout,
		clearTimeout,
	};
	vm.createContext(sandbox);
	vm.runInContext(source, sandbox, { filename: 'client.js' });
	assert.ok(registration, 'client.js registers a module');
	const clientModule = registration.factory((name) => {
		if (name === 'react') return React;
		if (name === 'react-dom') return { createPortal: (value) => value };
		throw new Error(`unexpected client import: ${name}`);
	});
	return { clientModule, styleTag };
}

/** Apply the module to a recording context and return its slot registrations. */
function applyClient(clientModule) {
	const registrations = [];
	const noop = () => {};
	let slotName;
	const scope = {
		effect: (fn) => { fn(); return noop; },
		remote: { settings: { describe: async () => ({}), mutate: async () => ({}) } },
	};
	clientModule.apply({
		effect: (fn) => { fn(); return noop; },
		on: () => noop,
		locale: { register: () => noop, bind: () => (key) => key },
		inject: (names, callback) => callback(scope),
		slots: {
			inject: (name, callback) => { slotName = name; callback(); },
			register: (options, component) => {
				registrations.push({ slot: slotName, options, component });
				return noop;
			},
		},
	});
	return registrations;
}

test('the client half registers its three surfaces', () => {
	const { clientModule } = loadClient();
	// Spread: the array is created inside the sandbox and carries its realm's
	// Array prototype, which deepStrictEqual would compare by identity.
	assert.deepEqual([...clientModule.inject], ['slots', 'locale']);
	const registrations = applyClient(clientModule);
	assert.deepEqual(
		registrations.map(({ slot, options }) => [slot, options.id]),
		[
			['settings.section', 'prompts'],
			['settings.section.icon', 'prompts'],
			['conversation.input.left', 'prompt-lib'],
		],
	);
});

test('the injected stylesheet is well formed and carries the responsive rules', () => {
	const { clientModule, styleTag } = loadClient();
	applyClient(clientModule);
	const css = styleTag.textContent;
	assert.ok(css.length > 0, 'a stylesheet is injected');
	assert.equal((css.match(/{/g) ?? []).length, (css.match(/}/g) ?? []).length);
	// Hover fills only apply where a pointer can hover, and the composer label
	// collapses in the narrow row, like the shipped mode controls.
	assert.match(css, /@media \(hover:hover\)\{\.dshPromptLib_trigger:hover/);
	assert.match(css, /@container \(max-width:460px\)\{\.dshPromptLib_triggerLabel\{display:none\}\}/);
	// Every custom property named by the plugin is a theme token, not a literal
	// color of its own.
	assert.deepEqual(
		[...css.matchAll(/var\((--[a-z0-9-]+)/g)].map(([, name]) => name).filter((name) => !name.startsWith('--dsw-')),
		[],
	);
});

test('the settings icon draws the prompts glyph at the requested size', () => {
	const { clientModule } = loadClient();
	const icon = applyClient(clientModule).find(({ slot }) => slot === 'settings.section.icon');
	assert.ok(icon, 'the icon slot is registered');
	const element = icon.component({ size: 20, active: true });
	const svg = element.type(element.props);
	assert.equal(svg.type, 'svg');
	assert.equal(svg.props.width, 20);
	assert.equal(svg.props.height, 20);
	assert.equal(svg.props['aria-hidden'], true);
});
