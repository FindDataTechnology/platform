"use strict";
(() => {
  // node_modules/@zag-js/anatomy/dist/create-anatomy.mjs
  var createAnatomy = (name, parts4 = []) => ({
    parts: (...values) => {
      if (isEmpty(parts4)) return createAnatomy(name, values);
      throw new Error("createAnatomy().parts(...) should only be called once. Did you mean to use .extendWith(...) ?");
    },
    extendWith: (...values) => createAnatomy(name, [...parts4, ...values]),
    omit: (...values) => createAnatomy(name, parts4.filter((part2) => !values.includes(part2))),
    rename: (newName) => createAnatomy(newName, parts4),
    keys: () => parts4,
    build: () => [...new Set(parts4)].reduce((prev2, part2) => Object.assign(prev2, { [part2]: {
      selector: [`&[data-scope="${toKebabCase(name)}"][data-part="${toKebabCase(part2)}"]`, `& [data-scope="${toKebabCase(name)}"][data-part="${toKebabCase(part2)}"]`].join(", "),
      attrs: {
        "data-scope": toKebabCase(name),
        "data-part": toKebabCase(part2)
      }
    } }), {})
  });
  var toKebabCase = (value) => value.replace(/([A-Z])([A-Z])/g, "$1-$2").replace(/([a-z])([A-Z])/g, "$1-$2").replace(/[\s_]+/g, "-").toLowerCase();
  var isEmpty = (v) => v.length === 0;

  // node_modules/@zag-js/dialog/dist/dialog.anatomy.mjs
  var anatomy = createAnatomy("dialog").parts("trigger", "backdrop", "positioner", "content", "title", "description", "closeTrigger");
  var parts = anatomy.build();

  // node_modules/@zag-js/dom-query/dist/shared.mjs
  var noop = () => void 0;
  var isObject = (v) => typeof v === "object" && v !== null;
  var dataAttr = (guard) => guard ? "" : void 0;
  var ariaAttr = (guard) => guard ? "true" : void 0;
  var BACKSLASH_RE = /\\/g;
  var DOUBLE_QUOTE_RE = /"/g;
  var cssesc = (value) => globalThis.CSS?.escape?.(value) ?? value.replace(BACKSLASH_RE, "\\\\").replace(DOUBLE_QUOTE_RE, '\\"');
  var getByOwnerId = (id) => `[data-ownedby~="${cssesc(String(id))}"]`;

  // node_modules/@zag-js/dom-query/dist/node.mjs
  var ELEMENT_NODE = 1;
  var DOCUMENT_NODE = 9;
  var DOCUMENT_FRAGMENT_NODE = 11;
  var isElement = (el) => isObject(el) && el.nodeType === ELEMENT_NODE && typeof el.nodeName === "string";
  var isHTMLElement = (el) => isObject(el) && el.nodeType === ELEMENT_NODE && typeof el.nodeName === "string";
  var isDocument = (el) => isObject(el) && el.nodeType === DOCUMENT_NODE;
  var isWindow = (el) => isObject(el) && el === el.window;
  var getNodeName = (node) => {
    if (isHTMLElement(node)) return node.localName || "";
    return "#document";
  };
  function isRootElement(node) {
    return [
      "html",
      "body",
      "#document"
    ].includes(getNodeName(node));
  }
  var isNode = (el) => isObject(el) && el.nodeType !== void 0;
  var isShadowRoot = (el) => isNode(el) && el.nodeType === DOCUMENT_FRAGMENT_NODE && "host" in el;
  var isInputElement = (el) => isHTMLElement(el) && el.localName === "input";
  var isAnchorElement = (el) => !!el?.matches("a[href]");
  var isElementVisible = (el) => {
    if (!isHTMLElement(el)) return false;
    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
  };
  function isActiveElement(element) {
    if (!element) return false;
    return getActiveElement(element.getRootNode()) === element;
  }
  var TEXTAREA_SELECT_REGEX = /(textarea|select)/;
  function isEditableElement(el) {
    if (el == null || !isHTMLElement(el)) return false;
    try {
      return isInputElement(el) && el.selectionStart != null || TEXTAREA_SELECT_REGEX.test(el.localName) || el.isContentEditable || el.getAttribute("contenteditable") === "true" || el.getAttribute("contenteditable") === "";
    } catch {
      return false;
    }
  }
  function contains(parent, child) {
    if (!parent || !child) return false;
    if (!isHTMLElement(parent) || !isNode(child)) return false;
    if (isHTMLElement(child) && parent === child) return true;
    if (parent.contains(child)) return true;
    const rootNode = child.getRootNode?.();
    if (rootNode && isShadowRoot(rootNode)) {
      let next2 = child;
      while (next2) {
        if (parent === next2) return true;
        next2 = next2.parentNode || next2.host;
      }
    }
    const frameEl = child.ownerDocument?.defaultView?.frameElement;
    if (frameEl && child.ownerDocument !== parent.ownerDocument) return contains(parent, frameEl);
    return false;
  }
  function getDocument(el) {
    if (isDocument(el)) return el;
    if (isWindow(el)) return el.document;
    return el?.ownerDocument ?? document;
  }
  function getDocumentElement(el) {
    return getDocument(el).documentElement;
  }
  function getWindow(el) {
    if (isShadowRoot(el)) return getWindow(el.host);
    if (isDocument(el)) return el.defaultView ?? window;
    if (isHTMLElement(el)) return el.ownerDocument?.defaultView ?? window;
    return window;
  }
  function getActiveElement(rootNode) {
    let activeElement = rootNode.activeElement;
    while (activeElement?.shadowRoot) {
      const el = activeElement.shadowRoot.activeElement;
      if (!el || el === activeElement) break;
      else activeElement = el;
    }
    return activeElement;
  }
  function isFocusOutside(activeEl, containers) {
    if (!activeEl || activeEl === getDocument(activeEl).body) return false;
    return !containers.some((container) => contains(container, activeEl));
  }
  function getParentNode(node) {
    if (getNodeName(node) === "html") return node;
    const result = node.assignedSlot || node.parentNode || isShadowRoot(node) && node.host || getDocumentElement(node);
    return isShadowRoot(result) ? result.host : result;
  }
  function getRootNode(node) {
    let result;
    try {
      result = node.getRootNode({ composed: true });
      if (isDocument(result) || isShadowRoot(result)) return result;
    } catch {
    }
    return node.ownerDocument ?? document;
  }

  // node_modules/@zag-js/dom-query/dist/computed-style.mjs
  var styleCache = /* @__PURE__ */ new WeakMap();
  function getComputedStyle(el) {
    if (!styleCache.has(el)) styleCache.set(el, getWindow(el).getComputedStyle(el));
    return styleCache.get(el);
  }

  // node_modules/@zag-js/dom-query/dist/platform.mjs
  var isDom = () => typeof document !== "undefined";
  function getPlatform() {
    return navigator.userAgentData?.platform ?? navigator.platform;
  }
  function getUserAgent() {
    const ua2 = navigator.userAgentData;
    if (ua2 && Array.isArray(ua2.brands)) return ua2.brands.map(({ brand, version }) => `${brand}/${version}`).join(" ");
    return navigator.userAgent;
  }
  var pt = (v) => isDom() && v.test(getPlatform());
  var ua = (v) => isDom() && v.test(getUserAgent());
  var IPHONE_REGEX = /^iPhone/i;
  var IPAD_REGEX = /^iPad/i;
  var MAC_REGEX = /^Mac/i;
  var FIREFOX_REGEX = /Firefox/i;
  var CHROME_REGEX = /Chrome/i;
  var WEBKIT_REGEX = /AppleWebKit/i;
  var ANDROID_REGEX = /Android/i;
  var isTouchDevice = () => isDom() && !!navigator.maxTouchPoints;
  var isIPhone = () => pt(IPHONE_REGEX);
  var isIPad = () => pt(IPAD_REGEX) || isMac() && navigator.maxTouchPoints > 1;
  var isIos = () => isIPhone() || isIPad();
  var isApple = () => isMac() || isIos();
  var isMac = () => pt(MAC_REGEX);
  var isFirefox = () => ua(FIREFOX_REGEX);
  var isChrome = () => ua(CHROME_REGEX);
  var isWebKit = () => ua(WEBKIT_REGEX) && !isChrome();
  var isAndroid = () => ua(ANDROID_REGEX);

  // node_modules/@zag-js/dom-query/dist/caret.mjs
  function setCaretToEnd(input) {
    if (!input) return;
    try {
      if (input.ownerDocument.activeElement !== input) return;
      const len = input.value.length;
      input.setSelectionRange(len, len);
    } catch {
    }
  }

  // node_modules/@zag-js/dom-query/dist/controller.mjs
  var INTERACTIVE_CONTAINER_ROLE = /* @__PURE__ */ new Set([
    "menu",
    "listbox",
    "dialog",
    "grid",
    "tree",
    "region",
    "application"
  ]);
  var isInteractiveContainerRole = (role) => INTERACTIVE_CONTAINER_ROLE.has(role);
  var getAriaControls = (element) => element.getAttribute("aria-controls")?.split(" ") || [];
  function isControlledElement(container, element) {
    const visitedIds = /* @__PURE__ */ new Set();
    const rootNode = getRootNode(container);
    const checkElement = (searchRoot) => {
      const controllingElements = searchRoot.querySelectorAll("[aria-controls]");
      for (const controller of controllingElements) {
        if (controller.getAttribute("aria-expanded") !== "true") continue;
        const controlledIds = getAriaControls(controller);
        for (const id of controlledIds) {
          if (!id || visitedIds.has(id)) continue;
          visitedIds.add(id);
          const controlledElement = rootNode.getElementById(id);
          if (controlledElement) {
            const role = controlledElement.getAttribute("role");
            const modal = controlledElement.getAttribute("aria-modal") === "true";
            if (role && isInteractiveContainerRole(role) && !modal) {
              if (controlledElement === element || controlledElement.contains(element)) return true;
              if (checkElement(controlledElement)) return true;
            }
          }
        }
      }
      return false;
    };
    return checkElement(container);
  }
  function findControlledElements(searchRoot, callback) {
    const rootNode = getRootNode(searchRoot);
    const visitedIds = /* @__PURE__ */ new Set();
    const findRecursive = (root) => {
      const controllingElements = root.querySelectorAll("[aria-controls]");
      for (const controller of controllingElements) {
        if (controller.getAttribute("aria-expanded") !== "true") continue;
        const controlledIds = getAriaControls(controller);
        for (const id of controlledIds) {
          if (!id || visitedIds.has(id)) continue;
          visitedIds.add(id);
          const controlledElement = rootNode.getElementById(id);
          if (controlledElement) {
            const role = controlledElement.getAttribute("role");
            const modal = controlledElement.getAttribute("aria-modal") === "true";
            if (role && INTERACTIVE_CONTAINER_ROLE.has(role) && !modal) {
              callback(controlledElement);
              findRecursive(controlledElement);
            }
          }
        }
      }
    };
    findRecursive(searchRoot);
  }
  function getControlledElements(container) {
    const controlledElements = /* @__PURE__ */ new Set();
    findControlledElements(container, (controlledElement) => {
      if (!container.contains(controlledElement)) controlledElements.add(controlledElement);
    });
    return Array.from(controlledElements);
  }
  function isInteractiveContainerElement(element) {
    const role = element.getAttribute("role");
    return Boolean(role && INTERACTIVE_CONTAINER_ROLE.has(role));
  }
  function isControllerElement(element) {
    return element.hasAttribute("aria-controls") && element.getAttribute("aria-expanded") === "true";
  }
  function hasControllerElements(element) {
    if (isControllerElement(element)) return true;
    return Boolean(element.querySelector?.('[aria-controls][aria-expanded="true"]'));
  }
  function isControlledByExpandedController(element) {
    if (!element.id) return false;
    const rootNode = getRootNode(element);
    const escapedId = CSS.escape(element.id);
    const selector = `[aria-controls~="${escapedId}"][aria-expanded="true"], [aria-controls="${escapedId}"][aria-expanded="true"]`;
    const controller = rootNode.querySelector(selector);
    return Boolean(controller && isInteractiveContainerElement(element));
  }

  // node_modules/@zag-js/dom-query/dist/event.mjs
  function getComposedPath(event) {
    return event.composedPath?.() ?? event.nativeEvent?.composedPath?.();
  }
  function getEventTarget(event) {
    return getComposedPath(event)?.[0] ?? event.target;
  }
  function isComposingEvent(event) {
    return getNativeEvent(event).isComposing || event.keyCode === 229;
  }
  function isVirtualClick(e) {
    if (e.pointerType === "" && e.isTrusted) return true;
    if (isAndroid() && e.pointerType) return e.type === "click" && e.buttons === 1;
    return e.detail === 0 && !e.pointerType;
  }
  var isLeftClick = (e) => e.button === 0;
  var isContextMenuEvent = (e) => {
    return e.button === 2 || isMac() && e.ctrlKey && e.button === 0;
  };
  var keyMap = {
    Up: "ArrowUp",
    Down: "ArrowDown",
    Esc: "Escape",
    " ": "Space",
    ",": "Comma",
    Left: "ArrowLeft",
    Right: "ArrowRight"
  };
  var rtlKeyMap = {
    ArrowLeft: "ArrowRight",
    ArrowRight: "ArrowLeft"
  };
  function getEventKey(event, options = {}) {
    const { dir = "ltr", orientation = "horizontal" } = options;
    let key = event.key;
    key = keyMap[key] ?? key;
    if (dir === "rtl" && orientation === "horizontal" && key in rtlKeyMap) key = rtlKeyMap[key];
    return key;
  }
  function getNativeEvent(event) {
    return event.nativeEvent ?? event;
  }
  var addDomEvent = (target, eventName, handler, options) => {
    const node = typeof target === "function" ? target() : target;
    node?.addEventListener(eventName, handler, options);
    return () => {
      node?.removeEventListener(eventName, handler, options);
    };
  };

  // node_modules/@zag-js/dom-query/dist/form.mjs
  function getDescriptor(el, options) {
    const { type = "HTMLInputElement", property = "value" } = options;
    const proto = getWindow(el)[type].prototype;
    return Object.getOwnPropertyDescriptor(proto, property) ?? {};
  }
  function getElementType(el) {
    if (el.localName === "input") return "HTMLInputElement";
    if (el.localName === "textarea") return "HTMLTextAreaElement";
    if (el.localName === "select") return "HTMLSelectElement";
  }
  function setElementValue(el, value, property = "value") {
    if (!el) return;
    const type = getElementType(el);
    if (type) getDescriptor(el, {
      type,
      property
    }).set?.call(el, value);
    el.setAttribute(property, value);
  }

  // node_modules/@zag-js/dom-query/dist/tabbable.mjs
  var isFrame = (el) => isHTMLElement(el) && el.tagName === "IFRAME";
  var NATURALLY_TABBABLE_REGEX = /^(audio|video|details)$/;
  function parseTabIndex(el) {
    const attr = el.getAttribute("tabindex");
    if (!attr) return NaN;
    return parseInt(attr, 10);
  }
  var hasTabIndex = (el) => !Number.isNaN(parseTabIndex(el));
  var hasNegativeTabIndex = (el) => parseTabIndex(el) < 0;
  function isRadioInput(element) {
    return isInputElement(element) && element.type === "radio";
  }
  function isTabbableRadio(element) {
    if (!isRadioInput(element) || !element.name) return true;
    if (element.checked) return true;
    const selector = `input[type="radio"][name="${CSS.escape(element.name)}"]`;
    const scope = element.form ?? element.ownerDocument;
    const group = Array.from(scope.querySelectorAll(selector)).filter((radio) => radio.form === element.form && isFocusable(radio));
    const checked = group.find((radio) => radio.checked);
    if (checked) return checked === element;
    return group[0] === element;
  }
  function getShadowRootForNode(element, getShadowRoot) {
    if (!getShadowRoot) return null;
    if (getShadowRoot === true) return element.shadowRoot || null;
    const result = getShadowRoot(element);
    return (result === true ? element.shadowRoot : result) || null;
  }
  function collectElementsWithShadowDOM(elements, getShadowRoot, filterFn) {
    const allElements = [...elements];
    const toProcess = [...elements];
    const processed = /* @__PURE__ */ new Set();
    const positionMap = /* @__PURE__ */ new Map();
    elements.forEach((el, i) => positionMap.set(el, i));
    let processIndex = 0;
    while (processIndex < toProcess.length) {
      const element = toProcess[processIndex++];
      if (!element || processed.has(element)) continue;
      processed.add(element);
      const shadowRoot = getShadowRootForNode(element, getShadowRoot);
      if (shadowRoot) {
        const shadowElements = Array.from(shadowRoot.querySelectorAll(focusableSelector)).filter(filterFn);
        const hostIndex = positionMap.get(element);
        if (hostIndex !== void 0) {
          const insertPosition = hostIndex + 1;
          allElements.splice(insertPosition, 0, ...shadowElements);
          shadowElements.forEach((el, i) => {
            positionMap.set(el, insertPosition + i);
          });
          for (let i = insertPosition + shadowElements.length; i < allElements.length; i++) positionMap.set(allElements[i], i);
        } else {
          const insertPosition = allElements.length;
          allElements.push(...shadowElements);
          shadowElements.forEach((el, i) => {
            positionMap.set(el, insertPosition + i);
          });
        }
        toProcess.push(...shadowElements);
      }
    }
    return allElements;
  }
  var focusableSelector = "input:not([type='hidden']):not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], button:not([disabled]), [tabindex], iframe, object, embed, area[href], audio[controls], video[controls], [contenteditable]:not([contenteditable='false']), details > summary:first-of-type";
  var getFocusables = (container, options = {}) => {
    if (!container) return [];
    const { includeContainer = false, getShadowRoot } = options;
    const elements = Array.from(container.querySelectorAll(focusableSelector));
    if ((includeContainer == true || includeContainer == "if-empty" && elements.length === 0) && isHTMLElement(container) && isFocusable(container)) elements.unshift(container);
    const focusableElements = [];
    for (const element of elements) {
      if (!isFocusable(element)) continue;
      if (isFrame(element) && element.contentDocument) {
        const frameBody = element.contentDocument.body;
        focusableElements.push(...getFocusables(frameBody, { getShadowRoot }));
        continue;
      }
      focusableElements.push(element);
    }
    if (getShadowRoot) return collectElementsWithShadowDOM(focusableElements, getShadowRoot, isFocusable);
    return focusableElements;
  };
  function isFocusable(element) {
    if (!isHTMLElement(element) || element.closest("[inert]")) return false;
    return element.matches(focusableSelector) && isElementVisible(element);
  }
  function getTabbables(container, options = {}) {
    if (!container) return [];
    const { includeContainer, getShadowRoot } = options;
    const elements = Array.from(container.querySelectorAll(focusableSelector));
    if (includeContainer && isTabbable(container)) elements.unshift(container);
    const tabbableElements = [];
    for (const element of elements) {
      if (!isTabbable(element)) continue;
      if (isFrame(element) && element.contentDocument) {
        const frameBody = element.contentDocument.body;
        tabbableElements.push(...getTabbables(frameBody, { getShadowRoot }));
        continue;
      }
      tabbableElements.push(element);
    }
    if (getShadowRoot) {
      const allElements = collectElementsWithShadowDOM(tabbableElements, getShadowRoot, isTabbable);
      if (!allElements.length && includeContainer) return elements;
      return allElements;
    }
    if (!tabbableElements.length && includeContainer) return elements;
    return tabbableElements;
  }
  function isTabbable(el) {
    if (isHTMLElement(el) && el.tabIndex > 0) return true;
    if (!isFocusable(el) || hasNegativeTabIndex(el)) return false;
    return isTabbableRadio(el);
  }
  function getTabIndex(node) {
    if (node.tabIndex < 0) {
      if ((NATURALLY_TABBABLE_REGEX.test(node.localName) || isEditableElement(node)) && !hasTabIndex(node)) return 0;
    }
    return node.tabIndex;
  }

  // node_modules/@zag-js/dom-query/dist/initial-focus.mjs
  function getInitialFocus(options) {
    const { root, getInitialEl, filter, enabled = true } = options;
    if (!enabled) return false;
    let node = typeof getInitialEl === "function" ? getInitialEl() : getInitialEl;
    if (node === false) return false;
    node || (node = root?.matches("[data-autofocus],[autofocus]") ? root : root?.querySelector("[data-autofocus],[autofocus]"));
    if (!node) node = getTabbables(root).filter((el) => filter ? filter(el) : true).find((el) => !el.hasAttribute("data-no-autofocus"));
    return node || root || void 0;
  }

  // node_modules/@zag-js/dom-query/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/typeof.mjs
  function _typeof(o) {
    "@babel/helpers - typeof";
    return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o2) {
      return typeof o2;
    } : function(o2) {
      return o2 && "function" == typeof Symbol && o2.constructor === Symbol && o2 !== Symbol.prototype ? "symbol" : typeof o2;
    }, _typeof(o);
  }

  // node_modules/@zag-js/dom-query/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPrimitive.mjs
  function toPrimitive(t, e) {
    if ("object" != _typeof(t) || !t) return t;
    var r;
    if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
      var i = r.call(t, e || "default");
      if ("object" != _typeof(i)) return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return ("string" === e ? String : Number)(t);
  }

  // node_modules/@zag-js/dom-query/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPropertyKey.mjs
  function toPropertyKey(t) {
    var i = toPrimitive(t, "string");
    return "symbol" == _typeof(i) ? i : i + "";
  }

  // node_modules/@zag-js/dom-query/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/defineProperty.mjs
  function _defineProperty(e, r, t) {
    return (r = toPropertyKey(r)) in e ? Object.defineProperty(e, r, {
      value: t,
      enumerable: true,
      configurable: true,
      writable: true
    }) : e[r] = t, e;
  }

  // node_modules/@zag-js/dom-query/dist/raf.mjs
  var AnimationFrame = class AnimationFrame2 {
    constructor() {
      _defineProperty(this, "id", null);
      _defineProperty(this, "fn_cleanup", void 0);
      _defineProperty(this, "cleanup", () => {
        this.cancel();
      });
    }
    static create() {
      return new AnimationFrame2();
    }
    request(fn) {
      this.cancel();
      this.id = globalThis.requestAnimationFrame(() => {
        this.id = null;
        this.fn_cleanup = fn?.();
      });
    }
    cancel() {
      if (this.id !== null) {
        globalThis.cancelAnimationFrame(this.id);
        this.id = null;
      }
      this.fn_cleanup?.();
      this.fn_cleanup = void 0;
    }
    isActive() {
      return this.id !== null;
    }
  };
  function raf(fn) {
    const frame = AnimationFrame.create();
    frame.request(fn);
    return frame.cleanup;
  }
  function nextTick(fn) {
    const set = /* @__PURE__ */ new Set();
    function raf3(fn2) {
      const id = globalThis.requestAnimationFrame(fn2);
      set.add(() => globalThis.cancelAnimationFrame(id));
    }
    raf3(() => raf3(fn));
    return function cleanup() {
      set.forEach((fn2) => fn2());
    };
  }
  function queueBeforeEvent(el, type, cb) {
    const cancelTimer = raf(() => {
      el.removeEventListener(type, exec, true);
      cb();
    });
    const exec = () => {
      cancelTimer();
      cb();
    };
    el.addEventListener(type, exec, {
      once: true,
      capture: true
    });
    return cancelTimer;
  }

  // node_modules/@zag-js/dom-query/dist/mutation-observer.mjs
  var targets = /* @__PURE__ */ new WeakMap();
  function normalizeOptions(options) {
    const config = {
      childList: !!options.childList,
      subtree: !!options.subtree,
      attributes: options.attributes ?? (options.attributeOldValue !== void 0 || options.attributeFilter !== void 0),
      characterData: options.characterData ?? options.characterDataOldValue !== void 0,
      attributeOldValue: !!options.attributeOldValue,
      characterDataOldValue: !!options.characterDataOldValue
    };
    if (options.attributeFilter !== void 0) config.attributeFilter = [...new Set(options.attributeFilter)].sort();
    return config;
  }
  function createSharedMutationObserver(options) {
    const config = normalizeOptions(options);
    const key = JSON.stringify(config);
    return { observe(target, listener) {
      const win = getWindow(target);
      if (typeof win.MutationObserver !== "function") return noop;
      const configurations = targets.get(target) ?? /* @__PURE__ */ new Map();
      let entry = configurations.get(key);
      if (!entry) {
        const listeners = /* @__PURE__ */ new Set();
        const observer = new win.MutationObserver((records) => {
          for (const callback2 of [...listeners]) {
            if (!listeners.has(callback2)) continue;
            try {
              callback2(records);
            } catch (error) {
              win.queueMicrotask(() => {
                throw error;
              });
            }
          }
        });
        observer.observe(target, config);
        entry = {
          observer,
          listeners
        };
        configurations.set(key, entry);
        targets.set(target, configurations);
      }
      const callback = (records) => listener(records);
      entry.listeners.add(callback);
      return () => {
        if (!entry.listeners.delete(callback) || entry.listeners.size > 0) return;
        entry.observer.disconnect();
        configurations.delete(key);
        if (configurations.size === 0) targets.delete(target);
      };
    } };
  }
  function observeAttributesImpl(node, options) {
    if (!node) return;
    const { attributes, callback: fn } = options;
    const obs = new (node.ownerDocument.defaultView || window).MutationObserver((changes) => {
      for (const change of changes) if (change.type === "attributes" && change.attributeName && attributes.includes(change.attributeName)) fn(change);
    });
    obs.observe(node, {
      attributes: true,
      attributeFilter: attributes
    });
    return () => obs.disconnect();
  }
  function observeAttributes(nodeOrFn, options) {
    const { defer } = options;
    const func = defer ? raf : (v) => v();
    const cleanups = [];
    cleanups.push(func(() => {
      const node = typeof nodeOrFn === "function" ? nodeOrFn() : nodeOrFn;
      cleanups.push(observeAttributesImpl(node, options));
    }));
    return () => {
      cleanups.forEach((fn) => fn?.());
    };
  }

  // node_modules/@zag-js/dom-query/dist/navigate.mjs
  function getModifierKeys(event) {
    return {
      metaKey: !!event?.metaKey,
      ctrlKey: !!event?.ctrlKey,
      shiftKey: !!event?.shiftKey,
      altKey: !!event?.altKey
    };
  }
  function hasModifierKey(modifiers) {
    return modifiers.metaKey || modifiers.ctrlKey || modifiers.shiftKey || modifiers.altKey;
  }
  function clickIfLink(el, modifiers) {
    const init = getModifierKeys(modifiers);
    const hasModifier = hasModifierKey(init);
    const click = () => {
      const win = getWindow(el);
      if (hasModifier && isWebKit() && isMac() && !isIPad()) el.dispatchEvent(new win.KeyboardEvent("keydown", {
        keyIdentifier: "Enter",
        ...init
      }));
      else el.dispatchEvent(new win.MouseEvent("click", init));
    };
    if (isFirefox()) queueBeforeEvent(el, "keyup", click);
    else queueMicrotask(click);
  }

  // node_modules/@zag-js/dom-query/dist/overflow.mjs
  function getNearestOverflowAncestor(el) {
    const parentNode = getParentNode(el);
    if (isRootElement(parentNode)) return getDocument(parentNode).body;
    if (isHTMLElement(parentNode) && isOverflowElement(parentNode)) return parentNode;
    return getNearestOverflowAncestor(parentNode);
  }
  var OVERFLOW_RE = /auto|scroll|overlay|hidden|clip/;
  var nonOverflowValues = /* @__PURE__ */ new Set(["inline", "contents"]);
  function isOverflowElement(el) {
    const { overflow, overflowX, overflowY, display } = getWindow(el).getComputedStyle(el);
    return OVERFLOW_RE.test(overflow + overflowY + overflowX) && !nonOverflowValues.has(display);
  }

  // node_modules/@zag-js/dom-query/dist/text-selection.mjs
  var state = "default";
  var userSelect = "";
  var elementMap = /* @__PURE__ */ new WeakMap();
  function disableTextSelectionImpl(options = {}) {
    const { target, doc } = options;
    const docNode = doc ?? document;
    const rootEl = docNode.documentElement;
    if (isIos()) {
      if (state === "default") {
        userSelect = rootEl.style.webkitUserSelect;
        rootEl.style.webkitUserSelect = "none";
      }
      state = "disabled";
    } else if (target) {
      elementMap.set(target, target.style.userSelect);
      target.style.userSelect = "none";
    }
    return () => restoreTextSelection({
      target,
      doc: docNode
    });
  }
  function restoreTextSelection(options = {}) {
    const { target, doc } = options;
    const rootEl = (doc ?? document).documentElement;
    if (isIos()) {
      if (state !== "disabled") return;
      state = "restoring";
      setTimeout(() => {
        nextTick(() => {
          if (state === "restoring") {
            if (rootEl.style.webkitUserSelect === "none") rootEl.style.webkitUserSelect = userSelect || "";
            userSelect = "";
            state = "default";
          }
        });
      }, 300);
    } else if (target && elementMap.has(target)) {
      const prevUserSelect = elementMap.get(target);
      if (target.style.userSelect === "none") target.style.userSelect = prevUserSelect ?? "";
      if (target.getAttribute("style") === "") target.removeAttribute("style");
      elementMap.delete(target);
    }
  }
  function disableTextSelection(options = {}) {
    const { defer, target, ...restOptions } = options;
    const func = defer ? raf : (v) => v();
    const cleanups = [];
    cleanups.push(func(() => {
      const node = typeof target === "function" ? target() : target;
      cleanups.push(disableTextSelectionImpl({
        ...restOptions,
        target: node
      }));
    }));
    return () => {
      cleanups.forEach((fn) => fn?.());
    };
  }

  // node_modules/@zag-js/dom-query/dist/query.mjs
  function queryAll(root, selector) {
    return Array.from(root?.querySelectorAll(selector) ?? []);
  }
  function query(root, selector) {
    return root?.querySelector(selector) ?? null;
  }

  // node_modules/@zag-js/dom-query/dist/rendered-parts.mjs
  var childListObserver = /* @__PURE__ */ createSharedMutationObserver({
    childList: true,
    subtree: true
  });
  function trackRenderedParts(options) {
    const { getContainerEl, getRootNode: getRootNode2, parts: parts4, onChange } = options;
    const keys2 = Object.keys(parts4);
    let prev2;
    const sync = () => {
      const next2 = {};
      for (const key of keys2) next2[key] = !!parts4[key]();
      if (prev2 && keys2.every((key) => prev2[key] === next2[key])) return;
      prev2 = next2;
      onChange(next2);
    };
    let stopObserving;
    const observeContainer = () => {
      const containerEl = getContainerEl();
      if (!containerEl) return false;
      stopObserving?.();
      sync();
      stopObserving = childListObserver.observe(containerEl, sync);
      return true;
    };
    const cancelFrame = raf(() => {
      if (observeContainer()) return;
      sync();
      const rootNode = getRootNode2?.();
      if (rootNode) stopObserving = childListObserver.observe(rootNode, observeContainer);
    });
    return () => {
      cancelFrame();
      stopObserving?.();
    };
  }

  // node_modules/@zag-js/dom-query/dist/scroll.mjs
  function getNearestScrollOffset(el, options) {
    const { rootEl } = options || {};
    if (!el || !rootEl || !rootEl.contains(el)) return null;
    const win = getWindow(rootEl);
    const rootRect = rootEl.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const rootStyle = win.getComputedStyle(rootEl);
    const elStyle = win.getComputedStyle(el);
    const scaleX = rootEl.offsetWidth ? rootRect.width / rootEl.offsetWidth : 1;
    const scaleY = rootEl.offsetHeight ? rootRect.height / rootEl.offsetHeight : 1;
    const { clientTop, clientLeft, clientWidth, clientHeight } = rootEl;
    const deltaY = alignNearest(clientTop + getLength(rootStyle.scrollPaddingTop, clientHeight), clientTop + clientHeight - getLength(rootStyle.scrollPaddingBottom, clientHeight), (elRect.top - rootRect.top) / scaleY - getNumericStyle(elStyle.scrollMarginTop), (elRect.bottom - rootRect.top) / scaleY + getNumericStyle(elStyle.scrollMarginBottom));
    const deltaX = alignNearest(clientLeft + getLength(rootStyle.scrollPaddingLeft, clientWidth), clientLeft + clientWidth - getLength(rootStyle.scrollPaddingRight, clientWidth), (elRect.left - rootRect.left) / scaleX - getNumericStyle(elStyle.scrollMarginLeft), (elRect.right - rootRect.left) / scaleX + getNumericStyle(elStyle.scrollMarginRight));
    if (deltaX === 0 && deltaY === 0) return null;
    return {
      top: rootEl.scrollTop + deltaY,
      left: rootEl.scrollLeft + deltaX
    };
  }
  function scrollToNearest(el, options) {
    const { rootEl } = options || {};
    const offset3 = getNearestScrollOffset(el, { rootEl });
    if (!rootEl || !offset3) return false;
    let behavior = options?.behavior;
    if (behavior === "smooth" && prefersReducedMotion(rootEl)) behavior = "instant";
    rootEl.scrollTo({
      ...offset3,
      ...behavior && { behavior }
    });
    return true;
  }
  function alignNearest(viewStart, viewEnd, start, end) {
    if (start < viewStart && end > viewEnd) return 0;
    const isLarger = end - start > viewEnd - viewStart;
    if (start < viewStart) return isLarger ? end - viewEnd : start - viewStart;
    if (end > viewEnd) return isLarger ? start - viewStart : end - viewEnd;
    return 0;
  }
  var prefersReducedMotion = (el) => !!getWindow(el).matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  var getNumericStyle = (value) => {
    const numericValue = Number.parseFloat(value);
    return Number.isNaN(numericValue) ? 0 : numericValue;
  };
  var getLength = (value, basis) => {
    const numericValue = getNumericStyle(value);
    return value.trim().endsWith("%") ? numericValue * basis / 100 : numericValue;
  };

  // node_modules/@zag-js/dom-query/dist/set.mjs
  function setStyle(el, style) {
    if (!el) return noop;
    const prev2 = Object.keys(style).reduce((acc, key) => {
      acc[key] = el.style.getPropertyValue(key);
      return acc;
    }, {});
    if (isEqual(prev2, style)) return noop;
    Object.assign(el.style, style);
    return () => {
      Object.assign(el.style, prev2);
      if (el.style.length === 0) el.removeAttribute("style");
    };
  }
  function setStyleProperty(el, prop, value) {
    if (!el) return noop;
    const prev2 = el.style.getPropertyValue(prop);
    if (prev2 === value) return noop;
    el.style.setProperty(prop, value);
    return () => {
      el.style.setProperty(prop, prev2);
      if (el.style.length === 0) el.removeAttribute("style");
    };
  }
  function isEqual(a, b) {
    return Object.keys(a).every((key) => a[key] === b[key]);
  }

  // node_modules/@zag-js/dom-query/dist/wait-for.mjs
  function waitForPromise(promise, controller, timeout) {
    const { signal } = controller;
    const wrappedPromise = new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(/* @__PURE__ */ new Error(`Timeout of ${timeout}ms exceeded`));
      }, timeout);
      signal.addEventListener("abort", () => {
        clearTimeout(timeoutId);
        reject(new DOMException("Promise aborted", "AbortError"));
      });
      promise.then((result) => {
        if (!signal.aborted) {
          clearTimeout(timeoutId);
          resolve(result);
        }
      }).catch((error) => {
        if (!signal.aborted) {
          clearTimeout(timeoutId);
          reject(error);
        }
      });
    });
    const abort = () => controller.abort();
    return [wrappedPromise, abort];
  }
  function waitForElement(target, options) {
    const { timeout, rootNode } = options;
    const win = getWindow(rootNode);
    const doc = getDocument(rootNode);
    const controller = new win.AbortController();
    let observer;
    const result = waitForPromise(new Promise((resolve) => {
      const el = target();
      if (el) {
        resolve(el);
        return;
      }
      observer = new win.MutationObserver(() => {
        const el2 = target();
        if (el2 && el2.isConnected) {
          observer?.disconnect();
          resolve(el2);
        }
      });
      observer.observe(doc.body, {
        childList: true,
        subtree: true
      });
    }), controller, timeout);
    const disconnect = () => observer?.disconnect();
    result[0].then(disconnect, disconnect);
    return result;
  }

  // node_modules/@zag-js/dom-query/dist/when-node.mjs
  var childListObserver2 = /* @__PURE__ */ createSharedMutationObserver({
    childList: true,
    subtree: true
  });
  function whenNode(nodeOrFn, fn, options = {}) {
    const { defer, onMissing, getRootNode: getRootNode2 } = options;
    const getNode = () => typeof nodeOrFn === "function" ? nodeOrFn() : nodeOrFn;
    const cleanups = [];
    const setup2 = (node) => {
      if (!node) return onMissing?.();
      cleanups.push(fn(node));
    };
    if (!defer) setup2(getNode());
    else {
      let cancelled = false;
      cleanups.push(() => {
        cancelled = true;
      });
      queueMicrotask(() => {
        if (cancelled) return;
        const committed = getNode();
        if (committed) {
          setup2(committed);
          return;
        }
        let settled = false;
        const settle = (node) => {
          if (cancelled || settled) return;
          settled = true;
          stopObserving();
          cancelFrame();
          setup2(node);
        };
        const rootNode = getRootNode2?.();
        const stopObserving = rootNode ? childListObserver2.observe(rootNode, () => {
          const node = getNode();
          if (node) settle(node);
        }) : noop;
        const cancelFrame = raf(() => settle(getNode()));
        cleanups.push(stopObserving, cancelFrame);
      });
    }
    return () => {
      cleanups.forEach((fn2) => fn2?.());
    };
  }

  // node_modules/@zag-js/utils/dist/array.mjs
  function toArray(v) {
    if (v == null) return [];
    return Array.isArray(v) ? v : [v];
  }
  var last = (v) => v[v.length - 1];
  var has = (v, t) => v.indexOf(t) !== -1;
  var add = (v, ...items) => v.concat(items);
  var remove = (v, ...items) => v.filter((t) => !items.includes(t));
  var addOrRemove = (v, item) => has(v, item) ? remove(v, item) : add(v, item);
  function chunk(v, size3) {
    return v.reduce((rows, value, index) => {
      if (index % size3 === 0) rows.push([value]);
      else last(rows)?.push(value);
      return rows;
    }, []);
  }

  // node_modules/@zag-js/utils/dist/equal.mjs
  var isArrayLike = (value) => value?.constructor.name === "Array";
  var isArrayEqual = (a, b) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!isEqual2(a[i], b[i])) return false;
    return true;
  };
  var isEqual2 = (a, b) => {
    if (Object.is(a, b)) return true;
    if (a == null && b != null || a != null && b == null) return false;
    if (typeof a?.isEqual === "function" && typeof b?.isEqual === "function") return a.isEqual(b);
    if (typeof a === "function" && typeof b === "function") return a.toString() === b.toString();
    if (isArrayLike(a) && isArrayLike(b)) return isArrayEqual(Array.from(a), Array.from(b));
    if (!(typeof a === "object") || !(typeof b === "object")) return false;
    const keys2 = Object.keys(b ?? /* @__PURE__ */ Object.create(null));
    const length = keys2.length;
    if (Object.keys(a).length !== length) return false;
    for (let i = 0; i < length; i++) if (!Reflect.has(a, keys2[i])) return false;
    for (let i = 0; i < length; i++) {
      const key = keys2[i];
      if (!isEqual2(a[key], b[key])) return false;
    }
    return true;
  };

  // node_modules/@zag-js/utils/dist/guard.mjs
  var isArray = (v) => Array.isArray(v);
  var isBoolean = (v) => v === true || v === false;
  var isObjectLike = (v) => v != null && typeof v === "object";
  var isObject2 = (v) => isObjectLike(v) && !isArray(v);
  var isString = (v) => typeof v === "string";
  var isFunction = (v) => typeof v === "function";
  var isNull = (v) => v == null;
  var hasProp = (obj, prop) => Object.prototype.hasOwnProperty.call(obj, prop);
  var baseGetTag = (v) => Object.prototype.toString.call(v);
  var fnToString = Function.prototype.toString;
  var objectCtorString = fnToString.call(Object);
  var isPlainObject = (v) => {
    if (!isObjectLike(v) || baseGetTag(v) != "[object Object]" || isFrameworkElement(v)) return false;
    const proto = Object.getPrototypeOf(v);
    if (proto === null) return true;
    const Ctor = hasProp(proto, "constructor") && proto.constructor;
    return typeof Ctor == "function" && Ctor instanceof Ctor && fnToString.call(Ctor) == objectCtorString;
  };
  var isReactElement = (x) => typeof x === "object" && x !== null && "$$typeof" in x && "props" in x;
  var isVueElement = (x) => typeof x === "object" && x !== null && "__v_isVNode" in x;
  var isFrameworkElement = (x) => isReactElement(x) || isVueElement(x);

  // node_modules/@zag-js/utils/dist/functions.mjs
  var runIfFn = (v, ...a) => {
    return (typeof v === "function" ? v(...a) : v) ?? void 0;
  };
  var identity = (v) => v();
  var noop2 = () => {
  };
  var callAll = (...fns) => (...a) => {
    fns.forEach(function(fn) {
      fn?.(...a);
    });
  };
  function match(key, record, ...args) {
    if (key in record) {
      const fn = record[key];
      return isFunction(fn) ? fn(...args) : fn;
    }
    const error = /* @__PURE__ */ new Error(`No matching key: ${JSON.stringify(key)} in ${JSON.stringify(Object.keys(record))}`);
    Error.captureStackTrace?.(error, match);
    throw error;
  }

  // node_modules/@zag-js/utils/dist/number.mjs
  var { floor, abs, round, min, max, pow, sign } = Math;
  var isNaN2 = (v) => Number.isNaN(v);
  var nan = (v) => isNaN2(v) ? 0 : v;
  var isValueWithinRange = (v, vmin, vmax) => {
    const value = nan(v);
    return (vmin == null || value >= vmin) && (vmax == null || value <= vmax);
  };
  var clampValue = (v, vmin, vmax) => min(max(nan(v), vmin), vmax);

  // node_modules/@zag-js/utils/dist/object.mjs
  function compact(obj) {
    if (!isPlainObject(obj) || obj === void 0) return obj;
    const keys2 = Reflect.ownKeys(obj).filter((key) => typeof key === "string");
    const filtered = {};
    for (const key of keys2) {
      const value = obj[key];
      if (value !== void 0) filtered[key] = compact(value);
    }
    return filtered;
  }
  function mergeWithDefault(defaults, overrides) {
    if (!overrides) return defaults;
    const result = { ...defaults };
    const source = overrides;
    for (const key in source) {
      const value = source[key];
      if (value !== void 0) result[key] = value;
    }
    return result;
  }

  // node_modules/@zag-js/utils/dist/warning.mjs
  function warn(...a) {
    const m = a.length === 1 ? a[0] : a[1];
    if ((a.length === 2 ? a[0] : true) && true) console.warn(m);
  }
  function invariant(...a) {
    const m = a.length === 1 ? a[0] : a[1];
    if ((a.length === 2 ? a[0] : true) && true) throw new Error(m);
  }
  function ensure(c, m) {
    if (c == null) throw new Error(m());
  }

  // node_modules/@zag-js/dialog/dist/dialog.dom.mjs
  var getPositionerId = (ctx) => ctx.ids?.positioner ?? `dialog:${ctx.id}:positioner`;
  var getBackdropId = (ctx) => ctx.ids?.backdrop ?? `dialog:${ctx.id}:backdrop`;
  var getContentId = (ctx) => ctx.ids?.content ?? `dialog:${ctx.id}:content`;
  var getTriggerId = (ctx, value) => {
    const customId = ctx.ids?.trigger;
    if (customId != null) return isFunction(customId) ? customId(value) : customId;
    return value ? `dialog:${ctx.id}:trigger:${value}` : `dialog:${ctx.id}:trigger`;
  };
  var getTitleId = (ctx) => ctx.ids?.title ?? `dialog:${ctx.id}:title`;
  var getDescriptionId = (ctx) => ctx.ids?.description ?? `dialog:${ctx.id}:description`;
  var getCloseTriggerId = (ctx) => ctx.ids?.closeTrigger ?? `dialog:${ctx.id}:close`;
  var getContentEl = (ctx) => ctx.getById(getContentId(ctx));
  var getPositionerEl = (ctx) => ctx.getById(getPositionerId(ctx));
  var getBackdropEl = (ctx) => ctx.getById(getBackdropId(ctx));
  var getTriggerEl = (ctx) => ctx.getById(getTriggerId(ctx));
  var getTitleEl = (ctx) => ctx.getById(getTitleId(ctx));
  var getDescriptionEl = (ctx) => ctx.getById(getDescriptionId(ctx));
  var getCloseTriggerEl = (ctx) => ctx.getById(getCloseTriggerId(ctx));
  var getTriggerEls = (ctx) => queryAll(ctx.getRootNode(), `[data-scope="dialog"][data-part="trigger"]${getByOwnerId(ctx.id)}`);
  var getActiveTriggerEl = (ctx, value) => {
    if (value == null) return getTriggerEl(ctx) ?? getTriggerEls(ctx)[0];
    return ctx.getById(getTriggerId(ctx, value));
  };
  var getReturnFocusEl = (ctx, options) => {
    const finalFocusEl = options.finalFocusEl?.();
    if (finalFocusEl) return finalFocusEl;
    if (options.triggerValue) {
      const activeTriggerEl = getActiveTriggerEl(ctx, options.triggerValue);
      if (activeTriggerEl) return activeTriggerEl;
    }
    return getTriggerEls(ctx)[0] ?? null;
  };

  // node_modules/@zag-js/dialog/dist/dialog.connect.mjs
  function connect(service, normalize) {
    const { state: state2, send, context, prop, scope } = service;
    const ariaLabel = prop("aria-label");
    const open = state2.matches("open");
    const triggerValue = context.get("triggerValue");
    return {
      open,
      modal: !!prop("modal"),
      setOpen(nextOpen) {
        send({
          type: nextOpen ? "OPEN" : "CLOSE",
          replaces: "open"
        });
      },
      triggerValue,
      setTriggerValue(value) {
        send({
          type: "TRIGGER_VALUE.SET",
          value
        });
      },
      getTriggerProps(props = {}) {
        const { value } = props;
        const current = value == null ? false : triggerValue === value;
        return normalize.button({
          ...parts.trigger.attrs,
          dir: prop("dir"),
          id: getTriggerId(scope, value),
          "data-ownedby": scope.id,
          "data-value": value,
          "aria-haspopup": "dialog",
          type: "button",
          "aria-expanded": value == null ? open : open && current,
          "data-state": open ? "open" : "closed",
          "aria-controls": getContentId(scope),
          "data-current": dataAttr(current),
          onClick(event) {
            if (event.defaultPrevented) return;
            send({
              type: open && value != null && !current ? "TRIGGER_VALUE.SET" : "TOGGLE",
              value
            });
          }
        });
      },
      getBackdropProps() {
        return normalize.element({
          ...parts.backdrop.attrs,
          dir: prop("dir"),
          hidden: !open,
          id: getBackdropId(scope),
          "data-state": open ? "open" : "closed"
        });
      },
      getPositionerProps() {
        return normalize.element({
          ...parts.positioner.attrs,
          dir: prop("dir"),
          id: getPositionerId(scope),
          style: compact({ pointerEvents: !open || !prop("modal") ? "none" : void 0 })
        });
      },
      getContentProps() {
        const rendered = context.get("rendered");
        return normalize.element({
          ...parts.content.attrs,
          dir: prop("dir"),
          role: prop("role"),
          hidden: !open,
          id: getContentId(scope),
          tabIndex: -1,
          "data-state": open ? "open" : "closed",
          "aria-modal": prop("modal"),
          "aria-label": ariaLabel || void 0,
          "aria-labelledby": ariaLabel || !rendered.title ? void 0 : getTitleId(scope),
          "aria-describedby": rendered.description ? getDescriptionId(scope) : void 0,
          style: compact({ pointerEvents: prop("modal") ? void 0 : "auto" })
        });
      },
      getTitleProps() {
        return normalize.element({
          ...parts.title.attrs,
          dir: prop("dir"),
          id: getTitleId(scope)
        });
      },
      getDescriptionProps() {
        return normalize.element({
          ...parts.description.attrs,
          dir: prop("dir"),
          id: getDescriptionId(scope)
        });
      },
      getCloseTriggerProps() {
        return normalize.button({
          ...parts.closeTrigger.attrs,
          dir: prop("dir"),
          id: getCloseTriggerId(scope),
          type: "button",
          onClick(event) {
            if (event.defaultPrevented) return;
            event.stopPropagation();
            send({ type: "CLOSE" });
          }
        });
      }
    };
  }

  // node_modules/@zag-js/aria-hidden/dist/walk-tree-outside.mjs
  var counterMap = /* @__PURE__ */ new WeakMap();
  var uncontrolledNodes = /* @__PURE__ */ new WeakMap();
  var markerMap = {};
  var lockCount = 0;
  var unwrapHost = (node) => node && (node.host || unwrapHost(node.parentNode));
  var correctTargets = (parent, targets2) => targets2.map((target) => {
    if (parent.contains(target)) return target;
    const correctedTarget = unwrapHost(target);
    if (correctedTarget && parent.contains(correctedTarget)) return correctedTarget;
    console.error("[zag-js > ariaHidden] target", target, "in not contained inside", parent, ". Doing nothing");
    return null;
  }).filter((x) => Boolean(x));
  var ignoreableNodes = /* @__PURE__ */ new Set([
    "script",
    "output",
    "status",
    "next-route-announcer"
  ]);
  var isIgnoredNode = (node) => {
    if (ignoreableNodes.has(node.localName)) return true;
    if (node.role === "status") return true;
    if (node.hasAttribute("aria-live")) return true;
    return node.matches("[data-live-announcer]");
  };
  var applyAttributeToOthers = (allTargets, props) => {
    var _markerMap;
    const { parentNode, markerName, attribute, followControlledElements = true } = props;
    const attributeValue = attribute === "aria-hidden" ? "true" : "";
    const targets2 = allTargets.filter((target) => parentNode.contains(target));
    if (!targets2.length) return () => {
    };
    (_markerMap = markerMap)[markerName] || (_markerMap[markerName] = /* @__PURE__ */ new WeakMap());
    const markerCounter = markerMap[markerName];
    const hiddenNodes = [];
    const elementsToKeep = /* @__PURE__ */ new Set();
    const elementsToStop = new Set(targets2);
    const keep = (el) => {
      if (!el || elementsToKeep.has(el)) return;
      elementsToKeep.add(el);
      keep(el.parentNode);
    };
    targets2.forEach((target) => {
      keep(target);
      if (followControlledElements && isHTMLElement(target)) findControlledElements(target, (controlledElement) => {
        keep(controlledElement);
        elementsToStop.add(controlledElement);
      });
    });
    const deep = (parent) => {
      if (!parent || elementsToStop.has(parent)) return;
      Array.prototype.forEach.call(parent.children, (node) => {
        if (elementsToKeep.has(node)) deep(node);
        else try {
          if (isIgnoredNode(node)) return;
          const alreadyHidden = attribute === "aria-hidden" ? node.getAttribute(attribute) === "true" : node.hasAttribute(attribute);
          const counterValue = (counterMap.get(node) || 0) + 1;
          const markerValue = (markerCounter.get(node) || 0) + 1;
          counterMap.set(node, counterValue);
          markerCounter.set(node, markerValue);
          hiddenNodes.push(node);
          if (counterValue === 1 && alreadyHidden) uncontrolledNodes.set(node, true);
          if (markerValue === 1) node.setAttribute(markerName, "");
          if (!alreadyHidden) node.setAttribute(attribute, attributeValue);
        } catch (e) {
          console.error("[zag-js > ariaHidden] cannot operate on ", node, e);
        }
      });
    };
    deep(parentNode);
    elementsToKeep.clear();
    lockCount++;
    return () => {
      hiddenNodes.forEach((node) => {
        const counterValue = counterMap.get(node) - 1;
        const markerValue = markerCounter.get(node) - 1;
        counterMap.set(node, counterValue);
        markerCounter.set(node, markerValue);
        if (!counterValue) {
          if (!uncontrolledNodes.has(node)) node.removeAttribute(attribute);
          uncontrolledNodes.delete(node);
        }
        if (!markerValue) node.removeAttribute(markerName);
      });
      lockCount--;
      if (!lockCount) {
        counterMap = /* @__PURE__ */ new WeakMap();
        uncontrolledNodes = /* @__PURE__ */ new WeakMap();
        markerMap = {};
      }
    };
  };
  function createLockStack() {
    const locks = [];
    return {
      add(lock) {
        locks[locks.length - 1]?.pause();
        locks.push(lock);
        lock.resume();
      },
      remove(lock) {
        const index = locks.indexOf(lock);
        if (index === -1) return;
        const isTop = index === locks.length - 1;
        locks.splice(index, 1);
        if (!isTop) return;
        lock.pause();
        locks[locks.length - 1]?.resume();
      }
    };
  }
  var lockStacks = /* @__PURE__ */ new WeakMap();
  var getLockStack = (doc) => {
    let stack = lockStacks.get(doc);
    if (!stack) {
      stack = createLockStack();
      lockStacks.set(doc, stack);
    }
    return stack;
  };
  var walkTreeOutside = (originalTarget, props) => {
    const { parentNode, attribute, followControlledElements = true } = props;
    const targets2 = correctTargets(parentNode, Array.isArray(originalTarget) ? originalTarget : [originalTarget]);
    if (!targets2.length) return () => {
    };
    const hiddenSelector = attribute === "aria-hidden" ? '[aria-hidden="true"]' : "[inert]";
    let undo;
    let observer;
    const apply = () => {
      const prevUndo = undo;
      undo = applyAttributeToOthers(targets2, props);
      prevUndo?.();
    };
    const release = () => {
      undo?.();
      undo = void 0;
    };
    const lock = {
      pause() {
        observer?.disconnect();
        observer = void 0;
        release();
      },
      resume() {
        apply();
        if (!followControlledElements) return;
        observer = new (getWindow(parentNode)).MutationObserver((records) => {
          if (records.some(({ target }) => isElement(target) && !target.closest(hiddenSelector))) apply();
        });
        observer.observe(parentNode, {
          attributes: true,
          attributeFilter: ["aria-expanded"],
          subtree: true
        });
      }
    };
    const lockStack = getLockStack(parentNode.ownerDocument);
    lockStack.add(lock);
    return () => lockStack.remove(lock);
  };

  // node_modules/@zag-js/aria-hidden/dist/aria-hidden.mjs
  var getParentNode2 = (originalTarget) => {
    return (Array.isArray(originalTarget) ? originalTarget[0] : originalTarget).ownerDocument.body;
  };
  var hideOthers = (originalTarget, parentNode = getParentNode2(originalTarget), markerName = "data-aria-hidden", followControlledElements = true) => {
    if (!parentNode) return;
    return walkTreeOutside(originalTarget, {
      parentNode,
      markerName,
      attribute: "aria-hidden",
      followControlledElements
    });
  };

  // node_modules/@zag-js/aria-hidden/dist/index.mjs
  var raf2 = (fn) => {
    const frameId = requestAnimationFrame(() => fn());
    return () => cancelAnimationFrame(frameId);
  };
  function ariaHidden(targetsOrFn, options = {}) {
    const { defer = true } = options;
    const func = defer ? raf2 : (v) => v();
    const cleanups = [];
    cleanups.push(func(() => {
      const elements = (typeof targetsOrFn === "function" ? targetsOrFn() : targetsOrFn).filter(Boolean);
      if (elements.length === 0) return;
      cleanups.push(hideOthers(elements));
    }));
    return () => {
      cleanups.forEach((fn) => fn?.());
    };
  }

  // node_modules/@zag-js/core/dist/memo.mjs
  function memo(getDeps, fn, opts) {
    let deps = [];
    let result;
    return (depArgs) => {
      const newDeps = getDeps(depArgs);
      if (!(newDeps.length !== deps.length || newDeps.some((dep, index) => !isEqual2(deps[index], dep)))) return result;
      deps = newDeps;
      result = fn(newDeps, depArgs);
      opts?.onChange?.(result);
      return result;
    };
  }

  // node_modules/@zag-js/core/dist/replace-tracker.mjs
  function createReplaceTracker() {
    const newest = /* @__PURE__ */ new Map();
    return {
      claim(key) {
        const token = Symbol(key);
        newest.set(key, token);
        return token;
      },
      isReplaced(key, token) {
        return newest.get(key) !== token;
      }
    };
  }

  // node_modules/@zag-js/core/dist/state.mjs
  var STATE_DELIMITER = ".";
  var ABSOLUTE_PREFIX = "#";
  var stateIndexCache = /* @__PURE__ */ new WeakMap();
  var stateIdIndexCache = /* @__PURE__ */ new WeakMap();
  function joinStatePath(parts4) {
    return parts4.join(STATE_DELIMITER);
  }
  function isAbsoluteStatePath(value) {
    return value.includes(STATE_DELIMITER);
  }
  function isExplicitAbsoluteStatePath(value) {
    return value.startsWith(ABSOLUTE_PREFIX);
  }
  function isChildTarget(value) {
    return value.startsWith(STATE_DELIMITER);
  }
  function stripAbsolutePrefix(value) {
    return isExplicitAbsoluteStatePath(value) ? value.slice(1) : value;
  }
  function appendStatePath(base, segment) {
    return base ? `${base}${STATE_DELIMITER}${segment}` : segment;
  }
  function buildStateIndex(machine4) {
    const index = /* @__PURE__ */ new Map();
    const idIndex = /* @__PURE__ */ new Map();
    const visit = (basePath, state2) => {
      index.set(basePath, state2);
      const stateId = state2.id;
      if (stateId) {
        if (idIndex.has(stateId)) invariant(`[zag-js] Duplicate state id: "${stateId}"`);
        idIndex.set(stateId, basePath);
      }
      const childStates = state2.states;
      if (!childStates) return;
      ensure(state2.initial, () => `[zag-js] Compound state "${basePath}" has child states but no "initial" property`);
      if (!(state2.initial in childStates)) invariant(`[zag-js] Compound state "${basePath}" has initial "${String(state2.initial)}" which is not a child state`);
      for (const [childKey, childState] of Object.entries(childStates)) {
        if (!childState) continue;
        const childPath = appendStatePath(basePath, childKey);
        visit(childPath, childState);
      }
    };
    for (const [topKey, topState] of Object.entries(machine4.states)) {
      if (!topState) continue;
      visit(topKey, topState);
    }
    return {
      index,
      idIndex
    };
  }
  function ensureStateIndex(machine4) {
    const cached = stateIndexCache.get(machine4);
    if (cached) return cached;
    const { index, idIndex } = buildStateIndex(machine4);
    stateIndexCache.set(machine4, index);
    stateIdIndexCache.set(machine4, idIndex);
    return index;
  }
  function getStatePathById(machine4, stateId) {
    ensureStateIndex(machine4);
    return stateIdIndexCache.get(machine4)?.get(stateId);
  }
  function toSegments(value) {
    if (!value) return [];
    return String(value).split(STATE_DELIMITER).filter(Boolean);
  }
  function getStateChain(machine4, state2) {
    if (!state2) return [];
    const stateIndex = ensureStateIndex(machine4);
    const segments = toSegments(state2);
    const chain = [];
    const statePath = [];
    for (const segment of segments) {
      statePath.push(segment);
      const path = joinStatePath(statePath);
      const current = stateIndex.get(path);
      if (!current) break;
      chain.push({
        path,
        state: current
      });
    }
    return chain;
  }
  function resolveAbsoluteStateValue(machine4, value) {
    const stateIndex = ensureStateIndex(machine4);
    const segments = toSegments(value);
    if (!segments.length) return value;
    const resolved = [];
    for (const segment of segments) {
      resolved.push(segment);
      const path = joinStatePath(resolved);
      if (!stateIndex.has(path)) return value;
    }
    let resolvedPath = joinStatePath(resolved);
    let current = stateIndex.get(resolvedPath);
    while (current?.initial) {
      const nextPath = `${resolvedPath}${STATE_DELIMITER}${current.initial}`;
      const nextState = stateIndex.get(nextPath);
      if (!nextState) break;
      resolvedPath = nextPath;
      current = nextState;
    }
    return resolvedPath;
  }
  function hasStatePath(machine4, value) {
    return ensureStateIndex(machine4).has(value);
  }
  function resolveStateValue(machine4, value, source) {
    const stateValue = String(value);
    if (isExplicitAbsoluteStatePath(stateValue)) {
      const stateId = stripAbsolutePrefix(stateValue);
      const statePath = getStatePathById(machine4, stateId);
      ensure(statePath, () => `[zag-js] Unknown state id: "${stateId}"`);
      return resolveAbsoluteStateValue(machine4, statePath);
    }
    if (isChildTarget(stateValue) && source) return resolveAbsoluteStateValue(machine4, appendStatePath(source, stateValue.slice(1)));
    if (!isAbsoluteStatePath(stateValue) && source) {
      const sourceSegments = toSegments(source);
      for (let index = sourceSegments.length - 1; index >= 1; index--) {
        const candidate = appendStatePath(sourceSegments.slice(0, index).join(STATE_DELIMITER), stateValue);
        if (hasStatePath(machine4, candidate)) return resolveAbsoluteStateValue(machine4, candidate);
      }
      if (hasStatePath(machine4, stateValue)) return resolveAbsoluteStateValue(machine4, stateValue);
    }
    return resolveAbsoluteStateValue(machine4, stateValue);
  }
  function findTransition(machine4, state2, eventType) {
    const chain = getStateChain(machine4, state2);
    for (let index = chain.length - 1; index >= 0; index--) {
      const transition = chain[index]?.state.on?.[eventType];
      if (transition) return {
        transitions: transition,
        source: chain[index]?.path
      };
    }
    return {
      transitions: machine4.on?.[eventType],
      source: void 0
    };
  }
  function getExitEnterStates(machine4, prevState, nextState, reenter) {
    const prevChain = prevState ? getStateChain(machine4, prevState) : [];
    const nextChain = getStateChain(machine4, nextState);
    let commonIndex = 0;
    while (commonIndex < prevChain.length && commonIndex < nextChain.length && prevChain[commonIndex]?.path === nextChain[commonIndex]?.path) commonIndex += 1;
    let exiting = prevChain.slice(commonIndex).reverse();
    let entering = nextChain.slice(commonIndex);
    const sameLeaf = prevChain[prevChain.length - 1]?.path === nextChain[nextChain.length - 1]?.path;
    if (reenter && sameLeaf) {
      exiting = prevChain.slice().reverse();
      entering = nextChain;
    }
    return {
      exiting,
      entering
    };
  }
  function matchesState(current, value) {
    if (!current) return false;
    return current === value || current.startsWith(`${value}${STATE_DELIMITER}`);
  }
  function hasTag(machine4, state2, tag) {
    return getStateChain(machine4, state2).some((item) => item.state.tags?.includes(tag));
  }

  // node_modules/@zag-js/core/dist/create-machine.mjs
  function createGuards() {
    return {
      and: (...guards2) => {
        return function andGuard(params) {
          return guards2.every((str) => params.guard(str));
        };
      },
      or: (...guards2) => {
        return function orGuard(params) {
          return guards2.some((str) => params.guard(str));
        };
      },
      not: (guard) => {
        return function notGuard(params) {
          return !params.guard(guard);
        };
      }
    };
  }
  function createMachine(config) {
    ensureStateIndex(config);
    return config;
  }
  function setup() {
    return {
      guards: createGuards(),
      createMachine: (config) => {
        return createMachine(config);
      },
      choose: (transitions) => {
        return function chooseFn({ choose: choose2 }) {
          return choose2(transitions)?.actions;
        };
      }
    };
  }

  // node_modules/@zag-js/core/dist/types.mjs
  var MachineStatus = /* @__PURE__ */ (function(MachineStatus2) {
    MachineStatus2["NotStarted"] = "Not Started";
    MachineStatus2["Started"] = "Started";
    MachineStatus2["Stopped"] = "Stopped";
    return MachineStatus2;
  })({});
  var INIT_STATE = "__init__";

  // node_modules/@zag-js/core/dist/scope.mjs
  function createScope(props) {
    const getRootNode2 = () => props.getRootNode?.() ?? document;
    const getDoc = () => getDocument(getRootNode2());
    const getWin = () => getDoc().defaultView ?? window;
    const getActiveElementFn = () => getActiveElement(getRootNode2());
    const getById = (id) => getRootNode2().getElementById(id);
    return {
      ...props,
      getRootNode: getRootNode2,
      getDoc,
      getWin,
      getActiveElement: getActiveElementFn,
      isActiveElement,
      getById
    };
  }

  // node_modules/@zag-js/interact-outside/dist/frame-utils.mjs
  function getWindowFrames(win) {
    const frames = {
      each(cb) {
        for (let i = 0; i < win.frames?.length; i += 1) {
          const frame = win.frames[i];
          if (frame) cb(frame);
        }
      },
      addEventListener(event, listener, options) {
        frames.each((frame) => {
          try {
            frame.document.addEventListener(event, listener, options);
          } catch {
          }
        });
        return () => {
          try {
            frames.removeEventListener(event, listener, options);
          } catch {
          }
        };
      },
      removeEventListener(event, listener, options) {
        frames.each((frame) => {
          try {
            frame.document.removeEventListener(event, listener, options);
          } catch {
          }
        });
      }
    };
    return frames;
  }
  function getParentWindow(win) {
    const parent = win.frameElement != null ? win.parent.document : null;
    return {
      addEventListener: (event, listener, options) => {
        try {
          parent?.addEventListener(event, listener, options);
        } catch {
        }
        return () => {
          try {
            parent?.removeEventListener(event, listener, options);
          } catch {
          }
        };
      },
      removeEventListener: (event, listener, options) => {
        try {
          parent?.removeEventListener(event, listener, options);
        } catch {
        }
      }
    };
  }

  // node_modules/@zag-js/interact-outside/dist/index.mjs
  var POINTER_OUTSIDE_EVENT = "pointerdown.outside";
  var FOCUS_OUTSIDE_EVENT = "focus.outside";
  function isComposedPathFocusable(composedPath) {
    for (const node of composedPath) if (isHTMLElement(node) && isFocusable(node)) return true;
    return false;
  }
  var isPointerEvent = (event) => "clientY" in event;
  function isEventPointWithin(node, event) {
    if (!isPointerEvent(event) || !node) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    return rect.top <= event.clientY && event.clientY <= rect.top + rect.height && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
  }
  function isPointInRect(rect, point) {
    return rect.y <= point.y && point.y <= rect.y + rect.height && rect.x <= point.x && point.x <= rect.x + rect.width;
  }
  function isEventWithinScrollbar(event, ancestor) {
    if (!ancestor || !isPointerEvent(event)) return false;
    const isScrollableY = ancestor.scrollHeight > ancestor.clientHeight;
    const onScrollbarY = isScrollableY && event.clientX > ancestor.offsetLeft + ancestor.clientWidth;
    const isScrollableX = ancestor.scrollWidth > ancestor.clientWidth;
    const onScrollbarX = isScrollableX && event.clientY > ancestor.offsetTop + ancestor.clientHeight;
    if (!isPointInRect({
      x: ancestor.offsetLeft,
      y: ancestor.offsetTop,
      width: ancestor.clientWidth + (isScrollableY ? 16 : 0),
      height: ancestor.clientHeight + (isScrollableX ? 16 : 0)
    }, {
      x: event.clientX,
      y: event.clientY
    })) return false;
    return onScrollbarY || onScrollbarX;
  }
  function trackInteractOutsideImpl(node, options) {
    const { exclude, onFocusOutside, onPointerDownOutside, onInteractOutside, defer, followControlledElements = true } = options;
    if (!node) return;
    const doc = getDocument(node);
    const win = getWindow(node);
    const frames = getWindowFrames(win);
    const parentWin = getParentWindow(win);
    function isEventOutside(event, target) {
      if (!isHTMLElement(target)) return false;
      if (!target.isConnected) return false;
      if (contains(node, target)) return false;
      if (isEventPointWithin(node, event)) return false;
      if (followControlledElements && isControlledElement(node, target)) return false;
      const triggerEl = doc.querySelector(`[aria-controls="${node.id}"]`);
      if (triggerEl) {
        if (isEventWithinScrollbar(event, getNearestOverflowAncestor(triggerEl))) return false;
      }
      if (isEventWithinScrollbar(event, getNearestOverflowAncestor(node))) return false;
      return !exclude?.(target);
    }
    const pointerdownCleanups = /* @__PURE__ */ new Set();
    const isInShadowRoot = isShadowRoot(node?.getRootNode());
    let isPointerDown = false;
    function onPointerDown(event) {
      isPointerDown = true;
      const onPointerUp = () => {
        isPointerDown = false;
      };
      doc.addEventListener("pointerup", onPointerUp, { once: true });
      win.addEventListener("pointerup", onPointerUp, { once: true });
      function handler(clickEvent) {
        const func = defer && !isTouchDevice() ? raf : (v) => v();
        const evt = clickEvent ?? event;
        const composedPath = evt?.composedPath?.() ?? [evt?.target];
        func(() => {
          const target = isInShadowRoot ? composedPath[0] : getEventTarget(event);
          if (!node || !isEventOutside(event, target)) return;
          if (onPointerDownOutside || onInteractOutside) {
            const handler2 = callAll(onPointerDownOutside, onInteractOutside);
            node.addEventListener(POINTER_OUTSIDE_EVENT, handler2, { once: true });
          }
          fireCustomEvent(node, POINTER_OUTSIDE_EVENT, {
            bubbles: false,
            cancelable: true,
            detail: {
              originalEvent: evt,
              contextmenu: isContextMenuEvent(evt),
              focusable: isComposedPathFocusable(composedPath),
              target
            }
          });
        });
      }
      if (event.pointerType === "touch") {
        pointerdownCleanups.forEach((fn) => fn());
        pointerdownCleanups.add(addDomEvent(doc, "click", handler, { once: true }));
        pointerdownCleanups.add(parentWin.addEventListener("click", handler, { once: true }));
        pointerdownCleanups.add(frames.addEventListener("click", handler, { once: true }));
      } else handler();
    }
    const cleanups = /* @__PURE__ */ new Set();
    const timer = setTimeout(() => {
      cleanups.add(addDomEvent(doc, "pointerdown", onPointerDown, true));
      cleanups.add(parentWin.addEventListener("pointerdown", onPointerDown, true));
      cleanups.add(frames.addEventListener("pointerdown", onPointerDown, true));
    }, 0);
    const focusFrame = AnimationFrame.create();
    function onFocusin(event) {
      if (isPointerDown) return;
      (defer ? (fn) => focusFrame.request(fn) : (fn) => fn())(() => {
        const composedPath = event?.composedPath?.() ?? [event?.target];
        const target = isInShadowRoot ? composedPath[0] : getEventTarget(event);
        if (!node || !isEventOutside(event, target)) return;
        if (onFocusOutside || onInteractOutside) {
          const handler = callAll(onFocusOutside, onInteractOutside);
          node.addEventListener(FOCUS_OUTSIDE_EVENT, handler, { once: true });
        }
        fireCustomEvent(node, FOCUS_OUTSIDE_EVENT, {
          bubbles: false,
          cancelable: true,
          detail: {
            originalEvent: event,
            contextmenu: false,
            focusable: isFocusable(target),
            target
          }
        });
      });
    }
    if (!isTouchDevice()) {
      cleanups.add(addDomEvent(doc, "focusin", onFocusin, true));
      cleanups.add(parentWin.addEventListener("focusin", onFocusin, true));
      cleanups.add(frames.addEventListener("focusin", onFocusin, true));
    }
    return () => {
      clearTimeout(timer);
      focusFrame.cancel();
      pointerdownCleanups.forEach((fn) => fn());
      cleanups.forEach((fn) => fn());
    };
  }
  function trackInteractOutside(nodeOrFn, options) {
    const { defer } = options;
    const func = defer ? raf : (v) => v();
    const cleanups = [];
    cleanups.push(func(() => {
      const node = typeof nodeOrFn === "function" ? nodeOrFn() : nodeOrFn;
      cleanups.push(trackInteractOutsideImpl(node, options));
    }));
    return () => {
      cleanups.forEach((fn) => fn?.());
    };
  }
  function fireCustomEvent(el, type, init) {
    const event = new (el.ownerDocument.defaultView || window).CustomEvent(type, init);
    return el.dispatchEvent(event);
  }

  // node_modules/@zag-js/dismissable/dist/escape-keydown.mjs
  function trackEscapeKeydown(node, fn) {
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (event.isComposing) return;
      fn?.(event);
    };
    return addDomEvent(getDocument(node), "keydown", handleKeyDown, { capture: true });
  }

  // node_modules/@zag-js/dismissable/dist/layer-stack.mjs
  var LAYER_REQUEST_DISMISS_EVENT = "layer:request-dismiss";
  var layerStack = {
    layers: [],
    branches: [],
    recentlyRemoved: /* @__PURE__ */ new Set(),
    count() {
      return this.layers.length;
    },
    pointerBlockingLayers() {
      return this.layers.filter((layer) => layer.pointerBlocking);
    },
    topMostPointerBlockingLayer() {
      return [...this.pointerBlockingLayers()].slice(-1)[0];
    },
    hasPointerBlockingLayer() {
      return this.pointerBlockingLayers().length > 0;
    },
    isBelowPointerBlockingLayer(node) {
      return this.indexOf(node) < (this.topMostPointerBlockingLayer() ? this.indexOf(this.topMostPointerBlockingLayer()?.node) : -1);
    },
    isTopMost(node) {
      return this.layers[this.count() - 1]?.node === node;
    },
    getNestedLayers(node) {
      const nested = /* @__PURE__ */ new Set([node]);
      return this.layers.slice(this.indexOf(node) + 1).filter((layer) => {
        if (!layer.parent || !nested.has(layer.parent)) return false;
        nested.add(layer.node);
        return true;
      });
    },
    getLayersByType(type) {
      return this.layers.filter((layer) => layer.type === type);
    },
    getNestedLayersByType(node, type) {
      if (this.indexOf(node) === -1) return [];
      return this.getNestedLayers(node).filter((layer) => layer.type === type);
    },
    getParentLayerOfType(node, type) {
      let parent = this.layers[this.indexOf(node)]?.parent;
      while (parent) {
        const layer = this.layers[this.indexOf(parent)];
        if (layer?.type === type) return layer;
        parent = layer?.parent;
      }
    },
    countNestedLayersOfType(node, type) {
      return this.getNestedLayersByType(node, type).length;
    },
    isInNestedLayer(node, target) {
      if (this.getNestedLayers(node).some((layer) => contains(layer.node, target))) return true;
      if (this.recentlyRemoved.size > 0) return true;
      return false;
    },
    isInBranch(target) {
      return Array.from(this.branches).some((branch) => contains(branch, target));
    },
    add(layer) {
      const existingIndex = this.indexOf(layer.node);
      if (existingIndex !== -1) {
        layer.parent = this.layers[existingIndex].parent;
        this.layers[existingIndex] = layer;
      } else {
        layer.parent = this.getParentNode(layer);
        this.layers.push(layer);
      }
      this.syncLayers();
    },
    getParentNode(layer) {
      const origins = layer.origins?.filter((origin) => origin?.isConnected);
      if (!origins?.length) return this.layers[this.count() - 1]?.node;
      return [...this.layers].reverse().find(({ node }) => origins.some((origin) => contains(node, origin)))?.node;
    },
    addBranch(node) {
      this.branches.push(node);
    },
    remove(node) {
      const index = this.indexOf(node);
      if (index < 0) return;
      const layer = this.layers[index];
      layer.styleTargets?.forEach((getTarget) => {
        const target = getTarget();
        if (target) clearLayerStyleMirror(target);
      });
      this.recentlyRemoved.add(node);
      nextTick(() => this.recentlyRemoved.delete(node));
      if (index < this.count() - 1) this.getNestedLayers(node).forEach((layer2) => layerStack.dismiss(layer2.node, node));
      this.layers.forEach((child) => {
        if (child.parent === node) child.parent = layer.parent;
      });
      this.layers.splice(index, 1);
      this.syncLayers();
    },
    removeBranch(node) {
      const index = this.branches.indexOf(node);
      if (index >= 0) this.branches.splice(index, 1);
    },
    syncLayers() {
      this.layers.forEach((layer, index) => {
        applyLayerStackMetadata(layer, index, layer.node);
        layer.styleTargets?.forEach((getTarget) => {
          const target = getTarget();
          if (!target || target === layer.node) return;
          applyLayerStackMetadata(layer, index, target);
          const { zIndex } = getComputedStyle(layer.node);
          target.style.setProperty("--z-index", zIndex);
        });
      });
    },
    indexOf(node) {
      return this.layers.findIndex((layer) => layer.node === node);
    },
    dismiss(node, parent) {
      const index = this.indexOf(node);
      if (index === -1) return;
      const layer = this.layers[index];
      addListenerOnce(node, LAYER_REQUEST_DISMISS_EVENT, (event) => {
        layer.requestDismiss?.(event);
        if (!event.defaultPrevented) layer?.dismiss();
      });
      fireCustomEvent2(node, LAYER_REQUEST_DISMISS_EVENT, {
        originalLayer: node,
        targetLayer: parent,
        originalIndex: index,
        targetIndex: parent ? this.indexOf(parent) : -1
      });
      this.syncLayers();
    },
    clear() {
      this.remove(this.layers[0].node);
    }
  };
  function applyLayerStackMetadata(layer, index, el) {
    el.style.setProperty("--layer-index", `${index}`);
    el.removeAttribute("data-nested");
    el.removeAttribute("data-has-nested");
    if (layerStack.getParentLayerOfType(layer.node, layer.type)) el.setAttribute("data-nested", layer.type);
    const nestedCount = layerStack.countNestedLayersOfType(layer.node, layer.type);
    if (nestedCount > 0) el.setAttribute("data-has-nested", layer.type);
    el.style.setProperty("--nested-layer-count", `${nestedCount}`);
  }
  function clearLayerStyleMirror(el) {
    el.style.removeProperty("--layer-index");
    el.style.removeProperty("--nested-layer-count");
    el.removeAttribute("data-nested");
    el.removeAttribute("data-has-nested");
  }
  function fireCustomEvent2(el, type, detail) {
    const event = new (el.ownerDocument.defaultView || window).CustomEvent(type, {
      cancelable: true,
      bubbles: true,
      detail
    });
    return el.dispatchEvent(event);
  }
  function addListenerOnce(el, type, callback) {
    el.addEventListener(type, callback, { once: true });
  }

  // node_modules/@zag-js/dismissable/dist/pointer-event-outside.mjs
  var originalBodyPointerEvents = /* @__PURE__ */ new WeakMap();
  var layerObservers = /* @__PURE__ */ new WeakMap();
  function getDesiredPointerEvents(node) {
    return layerStack.isBelowPointerBlockingLayer(node) ? "none" : "auto";
  }
  function applyPointerEvents(node) {
    const desired = getDesiredPointerEvents(node);
    if (node.style.pointerEvents !== desired) node.style.pointerEvents = desired;
  }
  function ensurePointerEventsObserver(node) {
    if (layerObservers.has(node)) return;
    const win = getWindow(node);
    if (typeof win.MutationObserver === "undefined") return;
    const observer = new win.MutationObserver(() => {
      if (!layerObservers.has(node)) return;
      applyPointerEvents(node);
    });
    observer.observe(node, {
      attributes: true,
      attributeFilter: ["style"]
    });
    layerObservers.set(node, observer);
  }
  function assignPointerEventToLayers() {
    layerStack.layers.forEach(({ node }) => {
      applyPointerEvents(node);
      ensurePointerEventsObserver(node);
    });
  }
  function clearPointerEvent(node) {
    const observer = layerObservers.get(node);
    if (observer) {
      observer.disconnect();
      layerObservers.delete(node);
    }
    node.style.pointerEvents = "";
  }
  function disablePointerEventsOutside(node, persistentElements) {
    const doc = getDocument(node);
    const cleanups = [];
    if (layerStack.hasPointerBlockingLayer() && !doc.body.hasAttribute("data-inert")) {
      originalBodyPointerEvents.set(doc.body, doc.body.style.pointerEvents);
      queueMicrotask(() => {
        const body = doc.body;
        if (!body) return;
        body.style.pointerEvents = "none";
        body.setAttribute("data-inert", "");
      });
    }
    persistentElements?.forEach((el) => {
      const [promise, abort] = waitForElement(() => {
        const node2 = el();
        return isHTMLElement(node2) ? node2 : null;
      }, { timeout: 1e3 });
      promise.then((el2) => cleanups.push(setStyle(el2, { pointerEvents: "auto" })));
      cleanups.push(abort);
    });
    return () => {
      if (layerStack.hasPointerBlockingLayer()) return;
      queueMicrotask(() => {
        const body = doc.body;
        if (!body) return;
        const original = originalBodyPointerEvents.get(body);
        if (original !== void 0) {
          body.style.pointerEvents = original;
          originalBodyPointerEvents.delete(body);
        }
        body.removeAttribute("data-inert");
        if (body.style.length === 0) body.removeAttribute("style");
      });
      cleanups.forEach((fn) => fn());
    };
  }

  // node_modules/@zag-js/dismissable/dist/dismissable-layer.mjs
  function trackDismissableElementImpl(node, options) {
    const { onDismiss, onRequestDismiss, pointerBlocking, exclude: excludeContainers, debug, type = "dialog", layerStyleTargets } = options;
    const resolveContainers = () => {
      const containers = typeof excludeContainers === "function" ? excludeContainers() : excludeContainers;
      return Array.isArray(containers) ? containers : [containers];
    };
    const triggers = resolveContainers().filter(Boolean);
    const layer = {
      dismiss: onDismiss,
      origins: triggers.length ? [node, ...triggers] : void 0,
      node,
      type,
      pointerBlocking,
      requestDismiss: onRequestDismiss,
      styleTargets: layerStyleTargets
    };
    layerStack.add(layer);
    assignPointerEventToLayers();
    function onPointerDownOutside(event) {
      const target = getEventTarget(event.detail.originalEvent);
      if (layerStack.isBelowPointerBlockingLayer(node) || layerStack.isInBranch(target)) return;
      options.onPointerDownOutside?.(event);
      options.onInteractOutside?.(event);
      if (event.defaultPrevented) return;
      if (debug) console.log("onPointerDownOutside:", event.detail.originalEvent);
      onDismiss?.(event);
    }
    function onFocusOutside(event) {
      const target = getEventTarget(event.detail.originalEvent);
      if (layerStack.isInBranch(target)) return;
      options.onFocusOutside?.(event);
      options.onInteractOutside?.(event);
      if (event.defaultPrevented) return;
      if (debug) console.log("onFocusOutside:", event.detail.originalEvent);
      onDismiss?.(event);
    }
    function onEscapeKeyDown(event) {
      if (!layerStack.isTopMost(node)) return;
      options.onEscapeKeyDown?.(event);
      if (!event.defaultPrevented && onDismiss) {
        event.preventDefault();
        onDismiss(event);
      }
    }
    function exclude(target) {
      const _containers = resolveContainers();
      const persistentElements = options.persistentElements?.map((fn) => fn()).filter(isHTMLElement);
      if (persistentElements) _containers.push(...persistentElements);
      return _containers.some((node2) => contains(node2, target)) || layerStack.isInNestedLayer(node, target);
    }
    const cleanups = [
      pointerBlocking ? disablePointerEventsOutside(node, options.persistentElements) : void 0,
      trackEscapeKeydown(node, onEscapeKeyDown),
      trackInteractOutside(node, {
        exclude,
        onFocusOutside,
        onPointerDownOutside,
        defer: options.defer
      })
    ];
    return () => {
      layerStack.remove(node);
      assignPointerEventToLayers();
      clearPointerEvent(node);
      cleanups.forEach((fn) => fn?.());
    };
  }
  function trackDismissableElement(nodeOrFn, options) {
    const { warnOnMissingNode = true } = options;
    return whenNode(nodeOrFn, (node) => trackDismissableElementImpl(node, options), {
      defer: options.defer,
      getRootNode: options.getRootNode,
      onMissing: warnOnMissingNode ? () => warn("[@zag-js/dismissable] node is `null` or `undefined`") : void 0
    });
  }

  // node_modules/@zag-js/focus-trap/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/typeof.mjs
  function _typeof2(o) {
    "@babel/helpers - typeof";
    return _typeof2 = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o2) {
      return typeof o2;
    } : function(o2) {
      return o2 && "function" == typeof Symbol && o2.constructor === Symbol && o2 !== Symbol.prototype ? "symbol" : typeof o2;
    }, _typeof2(o);
  }

  // node_modules/@zag-js/focus-trap/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPrimitive.mjs
  function toPrimitive2(t, e) {
    if ("object" != _typeof2(t) || !t) return t;
    var r;
    if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
      var i = r.call(t, e || "default");
      if ("object" != _typeof2(i)) return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return ("string" === e ? String : Number)(t);
  }

  // node_modules/@zag-js/focus-trap/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPropertyKey.mjs
  function toPropertyKey2(t) {
    var i = toPrimitive2(t, "string");
    return "symbol" == _typeof2(i) ? i : i + "";
  }

  // node_modules/@zag-js/focus-trap/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/defineProperty.mjs
  function _defineProperty2(e, r, t) {
    return (r = toPropertyKey2(r)) in e ? Object.defineProperty(e, r, {
      value: t,
      enumerable: true,
      configurable: true,
      writable: true
    }) : e[r] = t, e;
  }

  // node_modules/@zag-js/focus-trap/dist/focus-trap.mjs
  var activeFocusTraps = {
    activateTrap(trapStack, trap) {
      if (trapStack.length > 0) {
        const activeTrap = trapStack[trapStack.length - 1];
        if (activeTrap !== trap) activeTrap.pause();
      }
      const trapIndex = trapStack.indexOf(trap);
      if (trapIndex === -1) trapStack.push(trap);
      else {
        trapStack.splice(trapIndex, 1);
        trapStack.push(trap);
      }
    },
    deactivateTrap(trapStack, trap) {
      const trapIndex = trapStack.indexOf(trap);
      if (trapIndex !== -1) trapStack.splice(trapIndex, 1);
      if (trapStack.length > 0) trapStack[trapStack.length - 1].unpause();
    }
  };
  var sharedTrapStack = [];
  var FocusTrap = class {
    addPortalContainer(controlledElement) {
      const portalContainer = controlledElement.parentElement;
      if (portalContainer && !this.portalContainers.has(portalContainer)) {
        this.portalContainers.add(portalContainer);
        if (this.state.active && !this.state.paused) this.observePortalContainer(portalContainer);
      }
    }
    observePortalContainer(portalContainer) {
      this._mutationObserver?.observe(portalContainer, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-controls", "aria-expanded"]
      });
    }
    updatePortalContainers() {
      if (!this.config.followControlledElements) return;
      this.state.containers.forEach((container) => {
        getControlledElements(container).forEach((controlledElement) => {
          this.addPortalContainer(controlledElement);
        });
      });
    }
    get active() {
      return this.state.active;
    }
    get paused() {
      return this.state.paused;
    }
    constructor(elements, options) {
      _defineProperty2(this, "trapStack", void 0);
      _defineProperty2(this, "config", void 0);
      _defineProperty2(this, "doc", void 0);
      _defineProperty2(this, "state", {
        containers: [],
        containerGroups: [],
        tabbableGroups: [],
        nodeFocusedBeforeActivation: null,
        mostRecentlyFocusedNode: null,
        active: false,
        paused: false,
        delayInitialFocusTimer: void 0,
        recentNavEvent: void 0
      });
      _defineProperty2(this, "lastInteractionType", "keyboard");
      _defineProperty2(this, "portalContainers", /* @__PURE__ */ new Set());
      _defineProperty2(this, "listenerCleanups", []);
      _defineProperty2(this, "handleFocus", (event) => {
        const target = getEventTarget(event);
        const targetContained = this.findContainerIndex(target, event) >= 0;
        if (targetContained || isDocument(target)) {
          if (targetContained) this.state.mostRecentlyFocusedNode = target;
        } else {
          event.stopImmediatePropagation();
          let nextNode;
          let navAcrossContainers = true;
          if (this.state.mostRecentlyFocusedNode) {
            if (getTabIndex(this.state.mostRecentlyFocusedNode) > 0) {
              const mruContainerIdx = this.findContainerIndex(this.state.mostRecentlyFocusedNode);
              const { tabbableNodes } = this.state.containerGroups[mruContainerIdx];
              if (tabbableNodes.length > 0) {
                const mruTabIdx = tabbableNodes.findIndex((node) => node === this.state.mostRecentlyFocusedNode);
                if (mruTabIdx >= 0) {
                  if (this.config.isKeyForward(this.state.recentNavEvent)) {
                    if (mruTabIdx + 1 < tabbableNodes.length) {
                      nextNode = tabbableNodes[mruTabIdx + 1];
                      navAcrossContainers = false;
                    }
                  } else if (mruTabIdx - 1 >= 0) {
                    nextNode = tabbableNodes[mruTabIdx - 1];
                    navAcrossContainers = false;
                  }
                }
              }
            } else if (!this.state.containerGroups.some((g) => g.tabbableNodes.some((n) => getTabIndex(n) > 0))) navAcrossContainers = false;
          } else navAcrossContainers = false;
          if (navAcrossContainers) nextNode = this.findNextNavNode({
            target: this.state.mostRecentlyFocusedNode,
            isBackward: this.config.isKeyBackward(this.state.recentNavEvent)
          });
          if (nextNode) this.tryFocus(nextNode);
          else this.tryFocus(this.state.mostRecentlyFocusedNode || this.getInitialFocusNode());
        }
        this.state.recentNavEvent = void 0;
      });
      _defineProperty2(this, "handlePointerDown", (event) => {
        this.lastInteractionType = "pointer";
        const target = getEventTarget(event);
        if (this.findContainerIndex(target, event) >= 0) return;
        if (valueOrHandler(this.config.clickOutsideDeactivates, event)) {
          this.deactivate({ returnFocus: this.config.returnFocusOnDeactivate });
          return;
        }
        if (valueOrHandler(this.config.allowOutsideClick, event)) return;
        event.preventDefault();
      });
      _defineProperty2(this, "handleClick", (event) => {
        const target = getEventTarget(event);
        if (this.findContainerIndex(target, event) >= 0) return;
        if (valueOrHandler(this.config.clickOutsideDeactivates, event)) return;
        if (valueOrHandler(this.config.allowOutsideClick, event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      });
      _defineProperty2(this, "handleTabKey", (event) => {
        this.lastInteractionType = "keyboard";
        if (this.config.isKeyForward(event) || this.config.isKeyBackward(event)) {
          this.state.recentNavEvent = event;
          const isBackward = this.config.isKeyBackward(event);
          const destinationNode = this.findNextNavNode({
            event,
            isBackward
          });
          if (!destinationNode) return;
          if (isTabEvent(event)) event.preventDefault();
          this.tryFocus(destinationNode);
        }
      });
      _defineProperty2(this, "handleEscapeKey", (event) => {
        if (isEscapeEvent(event) && valueOrHandler(this.config.escapeDeactivates, event) !== false) {
          event.preventDefault();
          this.deactivate();
        }
      });
      _defineProperty2(this, "_mutationObserver", void 0);
      _defineProperty2(this, "setupMutationObserver", () => {
        const win = this.doc.defaultView || window;
        this._mutationObserver = new win.MutationObserver((mutations) => {
          if (mutations.some((mutation) => {
            return Array.from(mutation.removedNodes).some((node) => node === this.state.mostRecentlyFocusedNode);
          })) this.tryFocus(this.getInitialFocusNode());
          if (mutations.some((mutation) => {
            if (mutation.type === "attributes" && (mutation.attributeName === "aria-controls" || mutation.attributeName === "aria-expanded")) return true;
            if (mutation.type === "childList" && mutation.addedNodes.length > 0) return Array.from(mutation.addedNodes).some((node) => {
              if (node.nodeType !== Node.ELEMENT_NODE) return false;
              const element = node;
              if (hasControllerElements(element)) return true;
              if (element.id && !this.state.containers.some((c) => c.contains(element))) return isControlledByExpandedController(element);
              return false;
            });
            return false;
          }) && this.state.active && !this.state.paused) {
            this.updateTabbableNodes();
            this.updatePortalContainers();
          }
        });
      });
      _defineProperty2(this, "updateObservedNodes", () => {
        this._mutationObserver?.disconnect();
        if (this.state.active && !this.state.paused) {
          this.state.containers.map((container) => {
            this._mutationObserver?.observe(container, {
              subtree: true,
              childList: true,
              attributes: true,
              attributeFilter: ["aria-controls", "aria-expanded"]
            });
          });
          this.portalContainers.forEach((portalContainer) => {
            this.observePortalContainer(portalContainer);
          });
        }
      });
      _defineProperty2(this, "getInitialFocusNode", () => {
        let node = this.getNodeForOption("initialFocus", { hasFallback: true });
        if (node === false) return false;
        if (node === void 0 || node && !isFocusable(node)) {
          const activeElement = getActiveElement(this.doc);
          if (activeElement && this.findContainerIndex(activeElement) >= 0) node = activeElement;
          else {
            const firstTabbableGroup = this.state.tabbableGroups[0];
            node = firstTabbableGroup && firstTabbableGroup.firstTabbableNode || this.getNodeForOption("fallbackFocus");
          }
        } else if (node === null) node = this.getNodeForOption("fallbackFocus");
        if (!node) throw new Error("Your focus-trap needs to have at least one focusable element");
        if (!node.isConnected) node = this.getNodeForOption("fallbackFocus");
        if (!node || !node.isConnected) throw new Error("Your focus-trap needs to have at least one focusable element");
        return node;
      });
      _defineProperty2(this, "tryFocus", (node, focusOptions) => {
        if (node === false) return;
        if (node === getActiveElement(this.doc)) return;
        if (!node || !node.focus) {
          this.tryFocus(this.getInitialFocusNode());
          return;
        }
        node.focus({
          preventScroll: !!this.config.preventScroll,
          ...focusOptions
        });
        this.state.mostRecentlyFocusedNode = node;
        if (isSelectableInput(node)) node.select();
      });
      _defineProperty2(this, "deactivate", (deactivateOptions) => {
        if (!this.state.active) return this;
        const options2 = {
          onDeactivate: this.config.onDeactivate,
          onPostDeactivate: this.config.onPostDeactivate,
          checkCanReturnFocus: this.config.checkCanReturnFocus,
          ...deactivateOptions
        };
        clearTimeout(this.state.delayInitialFocusTimer);
        this.state.delayInitialFocusTimer = void 0;
        this.removeListeners();
        this.state.active = false;
        this.state.paused = false;
        this.updateObservedNodes();
        activeFocusTraps.deactivateTrap(this.trapStack, this);
        this.portalContainers.clear();
        const onDeactivate = this.getOption(options2, "onDeactivate");
        const onPostDeactivate = this.getOption(options2, "onPostDeactivate");
        const checkCanReturnFocus = this.getOption(options2, "checkCanReturnFocus");
        const returnFocus = this.getOption(options2, "returnFocus", "returnFocusOnDeactivate");
        onDeactivate?.();
        const finishDeactivation = () => {
          delay(() => {
            if (returnFocus && this.isSafeToOverrideFocus()) {
              const returnFocusNode = this.getReturnFocusNode(this.state.nodeFocusedBeforeActivation);
              const focusOptions = this.lastInteractionType === "keyboard" ? { focusVisible: true } : void 0;
              this.tryFocus(returnFocusNode, focusOptions);
            }
            onPostDeactivate?.();
          });
        };
        if (returnFocus && checkCanReturnFocus) {
          checkCanReturnFocus(this.getReturnFocusNode(this.state.nodeFocusedBeforeActivation)).then(finishDeactivation, finishDeactivation);
          return this;
        }
        finishDeactivation();
        return this;
      });
      _defineProperty2(this, "pause", (pauseOptions) => {
        if (this.state.paused || !this.state.active) return this;
        const onPause = this.getOption(pauseOptions, "onPause");
        const onPostPause = this.getOption(pauseOptions, "onPostPause");
        this.state.paused = true;
        onPause?.();
        this.removeListeners();
        this.updateObservedNodes();
        onPostPause?.();
        return this;
      });
      _defineProperty2(this, "unpause", (unpauseOptions) => {
        if (!this.state.paused || !this.state.active) return this;
        const onUnpause = this.getOption(unpauseOptions, "onUnpause");
        const onPostUnpause = this.getOption(unpauseOptions, "onPostUnpause");
        this.state.paused = false;
        onUnpause?.();
        try {
          this.updateTabbableNodes();
        } catch {
        }
        this.attachListeners();
        try {
          this.commitInitialFocus();
        } catch {
        }
        this.updateObservedNodes();
        onPostUnpause?.();
        return this;
      });
      _defineProperty2(this, "updateContainerElements", (containerElements) => {
        this.state.containers = Array.isArray(containerElements) ? containerElements.filter(Boolean) : [containerElements].filter(Boolean);
        if (this.state.active) this.updateTabbableNodes();
        this.updateObservedNodes();
        return this;
      });
      _defineProperty2(this, "getReturnFocusNode", (previousActiveElement) => {
        const node = this.getNodeForOption("setReturnFocus", { params: [previousActiveElement] });
        return node ? node : node === false ? false : previousActiveElement;
      });
      _defineProperty2(this, "getOption", (configOverrideOptions, optionName, configOptionName) => {
        return configOverrideOptions && configOverrideOptions[optionName] !== void 0 ? configOverrideOptions[optionName] : this.config[configOptionName || optionName];
      });
      _defineProperty2(this, "getNodeForOption", (optionName, { hasFallback = false, params = [] } = {}) => {
        let optionValue = this.config[optionName];
        if (typeof optionValue === "function") optionValue = optionValue(...params);
        if (optionValue === true) optionValue = void 0;
        if (!optionValue) {
          if (optionValue === void 0 || optionValue === false) return optionValue;
          throw new Error(`\`${optionName}\` was specified but was not a node, or did not return a node`);
        }
        let node = optionValue;
        if (typeof optionValue === "string") {
          try {
            node = this.doc.querySelector(optionValue);
          } catch (err) {
            throw new Error(`\`${optionName}\` appears to be an invalid selector; error="${err.message}"`);
          }
          if (!node) {
            if (!hasFallback) throw new Error(`\`${optionName}\` as selector refers to no known node`);
          }
        }
        return node;
      });
      _defineProperty2(this, "findNextNavNode", (opts) => {
        const { event, isBackward = false } = opts;
        const target = opts.target || getEventTarget(event);
        this.updateTabbableNodes();
        let destinationNode = null;
        if (this.state.tabbableGroups.length > 0) {
          const containerIndex = this.findContainerIndex(target, event);
          const containerGroup = containerIndex >= 0 ? this.state.containerGroups[containerIndex] : void 0;
          if (containerIndex < 0) {
            if (isBackward) destinationNode = this.state.tabbableGroups[this.state.tabbableGroups.length - 1].lastTabbableNode;
            else destinationNode = this.state.tabbableGroups[0].firstTabbableNode;
          } else if (isBackward) {
            let startOfGroupIndex = this.state.tabbableGroups.findIndex(({ firstTabbableNode }) => target === firstTabbableNode);
            if (startOfGroupIndex < 0 && (containerGroup?.container === target || isFocusable(target) && !isTabbable(target) && !containerGroup?.nextTabbableNode(target, false))) startOfGroupIndex = containerIndex;
            if (startOfGroupIndex >= 0) {
              const destinationGroupIndex = startOfGroupIndex === 0 ? this.state.tabbableGroups.length - 1 : startOfGroupIndex - 1;
              const destinationGroup = this.state.tabbableGroups[destinationGroupIndex];
              destinationNode = getTabIndex(target) >= 0 ? destinationGroup.lastTabbableNode : destinationGroup.lastDomTabbableNode;
            } else if (!isTabEvent(event)) destinationNode = containerGroup?.nextTabbableNode(target, false);
          } else {
            let lastOfGroupIndex = this.state.tabbableGroups.findIndex(({ lastTabbableNode }) => target === lastTabbableNode);
            if (lastOfGroupIndex < 0 && (containerGroup?.container === target || isFocusable(target) && !isTabbable(target) && !containerGroup?.nextTabbableNode(target))) lastOfGroupIndex = containerIndex;
            if (lastOfGroupIndex >= 0) {
              const destinationGroupIndex = lastOfGroupIndex === this.state.tabbableGroups.length - 1 ? 0 : lastOfGroupIndex + 1;
              const destinationGroup = this.state.tabbableGroups[destinationGroupIndex];
              destinationNode = getTabIndex(target) >= 0 ? destinationGroup.firstTabbableNode : destinationGroup.firstDomTabbableNode;
            } else if (!isTabEvent(event)) destinationNode = containerGroup?.nextTabbableNode(target);
          }
        } else destinationNode = this.getNodeForOption("fallbackFocus");
        return destinationNode;
      });
      this.trapStack = options.trapStack || sharedTrapStack;
      const config = {
        returnFocusOnDeactivate: true,
        escapeDeactivates: true,
        delayInitialFocus: true,
        followControlledElements: true,
        isKeyForward,
        isKeyBackward,
        ...options
      };
      this.doc = config.document || getDocument(Array.isArray(elements) ? elements[0] : elements);
      this.config = config;
      this.updateContainerElements(elements);
      this.setupMutationObserver();
    }
    findContainerIndex(element, event) {
      const composedPath = typeof event?.composedPath === "function" ? event.composedPath() : void 0;
      return this.state.containerGroups.findIndex(({ container, tabbableNodes }) => container.contains(element) || composedPath?.includes(container) || tabbableNodes.find((node) => node === element) || this.isControlledElement(container, element) || this.isPersistentElement(element, event));
    }
    isControlledElement(container, element) {
      if (!this.config.followControlledElements) return false;
      return isControlledElement(container, element);
    }
    isPersistentElement(element, event) {
      const persistentElements = this.config.persistentElements;
      if (!persistentElements || persistentElements.length === 0) return false;
      const composedPath = typeof event?.composedPath === "function" ? event.composedPath() : void 0;
      return persistentElements.some((getEl) => {
        const el = getEl();
        return contains(el, element) || el != null && composedPath?.includes(el);
      });
    }
    updateTabbableNodes() {
      this.state.containerGroups = this.state.containers.map((container) => {
        const tabbableNodes = getTabbables(container, { getShadowRoot: this.config.getShadowRoot });
        const focusableNodes = getFocusables(container, { getShadowRoot: this.config.getShadowRoot });
        const firstTabbableNode = tabbableNodes[0];
        const lastTabbableNode = tabbableNodes[tabbableNodes.length - 1];
        const firstDomTabbableNode = firstTabbableNode;
        const lastDomTabbableNode = lastTabbableNode;
        let posTabIndexesFound = false;
        for (let i = 0; i < tabbableNodes.length; i++) if (getTabIndex(tabbableNodes[i]) > 0) {
          posTabIndexesFound = true;
          break;
        }
        function nextTabbableNode(node, forward = true) {
          const nodeIdx = tabbableNodes.indexOf(node);
          if (nodeIdx >= 0) return tabbableNodes[nodeIdx + (forward ? 1 : -1)];
          const focusableIdx = focusableNodes.indexOf(node);
          if (focusableIdx < 0) return void 0;
          if (forward) {
            for (let i = focusableIdx + 1; i < focusableNodes.length; i++) if (isTabbable(focusableNodes[i])) return focusableNodes[i];
          } else for (let i = focusableIdx - 1; i >= 0; i--) if (isTabbable(focusableNodes[i])) return focusableNodes[i];
        }
        return {
          container,
          tabbableNodes,
          focusableNodes,
          posTabIndexesFound,
          firstTabbableNode,
          lastTabbableNode,
          firstDomTabbableNode,
          lastDomTabbableNode,
          nextTabbableNode
        };
      });
      this.state.tabbableGroups = this.state.containerGroups.filter((group) => group.tabbableNodes.length > 0);
      if (this.state.tabbableGroups.length <= 0 && !this.getNodeForOption("fallbackFocus")) throw new Error("Your focus-trap must have at least one container with at least one tabbable node in it at all times");
      if (this.state.containerGroups.find((g) => g.posTabIndexesFound) && this.state.containerGroups.length > 1) throw new Error("At least one node with a positive tabindex was found in one of your focus-trap's multiple containers. Positive tabindexes are only supported in single-container focus-traps.");
    }
    attachListeners() {
      if (!this.state.active) return;
      activeFocusTraps.activateTrap(this.trapStack, this);
      this.listenerCleanups.push(addDomEvent(this.doc, "focusin", this.handleFocus, true), addDomEvent(this.doc, "mousedown", this.handlePointerDown, {
        capture: true,
        passive: false
      }), addDomEvent(this.doc, "touchstart", this.handlePointerDown, {
        capture: true,
        passive: false
      }), addDomEvent(this.doc, "click", this.handleClick, {
        capture: true,
        passive: false
      }), addDomEvent(this.doc, "keydown", this.handleTabKey, {
        capture: true,
        passive: false
      }), addDomEvent(this.doc, "keydown", this.handleEscapeKey));
      return this;
    }
    commitInitialFocus() {
      this.state.delayInitialFocusTimer = this.config.delayInitialFocus ? delay(() => {
        this.tryFocus(this.getInitialFocusNode());
      }) : this.tryFocus(this.getInitialFocusNode());
      return this;
    }
    addListeners() {
      if (!this.state.active) return;
      this.attachListeners();
      this.commitInitialFocus();
      return this;
    }
    removeListeners() {
      if (!this.state.active) return;
      this.listenerCleanups.forEach((cleanup) => cleanup());
      this.listenerCleanups = [];
      return this;
    }
    containsElement(element) {
      return this.state.containers.some((container) => contains(container, element));
    }
    isSafeToOverrideFocus() {
      const activeEl = getActiveElement(this.doc);
      if (!activeEl || activeEl === this.doc.body) return true;
      if (this.containsElement(activeEl)) return true;
      return this.trapStack.some((trap) => trap !== this && trap.containsElement(activeEl));
    }
    activate(activateOptions) {
      if (this.state.active) return this;
      const onActivate = this.getOption(activateOptions, "onActivate");
      const onPostActivate = this.getOption(activateOptions, "onPostActivate");
      const checkCanFocusTrap = this.getOption(activateOptions, "checkCanFocusTrap");
      if (!checkCanFocusTrap) this.updateTabbableNodes();
      this.state.active = true;
      this.state.paused = false;
      this.state.nodeFocusedBeforeActivation = getActiveElement(this.doc);
      onActivate?.();
      const finishActivation = () => {
        if (checkCanFocusTrap) this.updateTabbableNodes();
        this.addListeners();
        this.updateObservedNodes();
        onPostActivate?.();
      };
      if (checkCanFocusTrap) {
        checkCanFocusTrap(this.state.containers.concat()).then(finishActivation, finishActivation);
        return this;
      }
      finishActivation();
      return this;
    }
  };
  var isKeyboardEvent = (event) => event?.type === "keydown";
  var isTabEvent = (event) => isKeyboardEvent(event) && event?.key === "Tab";
  var isKeyForward = (e) => isKeyboardEvent(e) && e.key === "Tab" && !e?.shiftKey;
  var isKeyBackward = (e) => isKeyboardEvent(e) && e.key === "Tab" && e?.shiftKey;
  var valueOrHandler = (value, ...params) => typeof value === "function" ? value(...params) : value;
  var isEscapeEvent = (event) => !event.isComposing && event.key === "Escape";
  var delay = (fn) => setTimeout(fn, 0);
  var isSelectableInput = (node) => node.localName === "input" && "select" in node && typeof node.select === "function";

  // node_modules/@zag-js/focus-trap/dist/index.mjs
  function trapFocus(el, options = {}) {
    const { getRootNode: getRootNode2, ...trapOptions } = options;
    const elements = Array.isArray(el) ? el : [el];
    const resolve = (e) => typeof e === "function" ? e() : e;
    let trap;
    const activate = () => {
      if (trap) return;
      const resolvedElements = elements.map(resolve).filter((e) => e != null);
      if (resolvedElements.length === 0) return;
      const primaryEl = resolvedElements[0];
      trap = new FocusTrap(resolvedElements, {
        escapeDeactivates: false,
        allowOutsideClick: true,
        preventScroll: true,
        returnFocusOnDeactivate: true,
        delayInitialFocus: false,
        fallbackFocus: primaryEl,
        ...trapOptions,
        document: getDocument(primaryEl)
      });
      try {
        trap.activate();
      } catch {
      }
    };
    const cancelFrame = raf(activate);
    const cancelEarly = whenNode(() => resolve(elements[0]), (node) => {
      if (isElementVisible(node)) activate();
    }, {
      defer: true,
      getRootNode: getRootNode2
    });
    return function destroy() {
      trap?.deactivate();
      cancelFrame();
      cancelEarly();
    };
  }

  // node_modules/@zag-js/remove-scroll/dist/index.mjs
  var LOCK_CLASSNAME = "data-scroll-lock";
  var lockMap = /* @__PURE__ */ new WeakMap();
  function getPaddingProperty(documentElement) {
    const documentLeft = documentElement.getBoundingClientRect().left;
    return Math.round(documentLeft) + documentElement.scrollLeft ? "paddingLeft" : "paddingRight";
  }
  function hasStableScrollbarGutter(element) {
    const scrollbarGutter = getComputedStyle(element)?.scrollbarGutter;
    return scrollbarGutter === "stable" || scrollbarGutter?.startsWith("stable ") === true;
  }
  function getScrollContainer(doc) {
    const { documentElement, body } = doc;
    return isOverflowElement(documentElement) ? documentElement : body;
  }
  function applyLock(doc) {
    const win = doc.defaultView ?? window;
    const { documentElement, body } = doc;
    const scroller = getScrollContainer(doc);
    const hasStableGutter = hasStableScrollbarGutter(documentElement) || hasStableScrollbarGutter(body);
    const scrollbarWidth = win.innerWidth - documentElement.clientWidth;
    body.setAttribute(LOCK_CLASSNAME, "");
    const setScrollbarWidthProperty = () => setStyleProperty(documentElement, "--scrollbar-width", `${scrollbarWidth}px`);
    const paddingProperty = getPaddingProperty(documentElement);
    const setScrollerStyle = () => {
      const styles = { overflow: "hidden" };
      if (!hasStableGutter && scrollbarWidth > 0) styles[paddingProperty] = `${scrollbarWidth}px`;
      return setStyle(scroller, styles);
    };
    const setBodyStyleIOS = () => {
      const { scrollX, scrollY, visualViewport } = win;
      const offsetLeft = visualViewport?.offsetLeft ?? 0;
      const offsetTop = visualViewport?.offsetTop ?? 0;
      const styles = {
        position: "fixed",
        overflow: "hidden",
        top: `${-(scrollY - Math.floor(offsetTop))}px`,
        left: `${-(scrollX - Math.floor(offsetLeft))}px`,
        right: "0"
      };
      if (!hasStableGutter && scrollbarWidth > 0) styles[paddingProperty] = `${scrollbarWidth}px`;
      const restoreStyle = setStyle(body, styles);
      return () => {
        restoreStyle?.();
        win.scrollTo({
          left: scrollX,
          top: scrollY,
          behavior: "instant"
        });
      };
    };
    const cleanups = [setScrollbarWidthProperty(), isIos() ? setBodyStyleIOS() : setScrollerStyle()];
    return () => {
      cleanups.forEach((fn) => fn?.());
      body.removeAttribute(LOCK_CLASSNAME);
    };
  }
  function preventBodyScroll(_document) {
    const doc = _document ?? document;
    let state2 = lockMap.get(doc);
    if (!state2) {
      state2 = {
        count: 0,
        cleanup: applyLock(doc)
      };
      lockMap.set(doc, state2);
    }
    state2.count++;
    const lockState = state2;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lockState.count--;
      if (lockState.count === 0) {
        lockState.cleanup();
        lockMap.delete(doc);
      }
    };
  }

  // node_modules/@zag-js/dialog/dist/dialog.machine.mjs
  var machine = createMachine({
    props({ props, scope }) {
      const alertDialog = props.role === "alertdialog";
      const initialFocusEl = alertDialog ? () => getCloseTriggerEl(scope) : void 0;
      const modal = typeof props.modal === "boolean" ? props.modal : true;
      return {
        role: "dialog",
        modal,
        trapFocus: modal,
        preventScroll: modal,
        closeOnInteractOutside: modal && !alertDialog,
        closeOnEscape: true,
        restoreFocus: true,
        initialFocusEl,
        ...props
      };
    },
    initialState({ prop }) {
      return prop("open") || prop("defaultOpen") ? "open" : "closed";
    },
    context({ bindable: bindable2, prop, scope }) {
      return {
        rendered: bindable2(() => ({ defaultValue: {
          title: true,
          description: true
        } })),
        triggerValue: bindable2(() => ({
          defaultValue: prop("defaultTriggerValue") ?? null,
          value: prop("triggerValue"),
          onChange(value) {
            const onTriggerValueChange = prop("onTriggerValueChange");
            if (!onTriggerValueChange) return;
            onTriggerValueChange({
              value,
              triggerElement: getActiveTriggerEl(scope, value)
            });
          }
        }))
      };
    },
    refs() {
      return { returnFocusEl: null };
    },
    watch({ track, action, prop }) {
      track([() => prop("open")], () => {
        action(["toggleVisibility"]);
      });
    },
    states: {
      open: {
        entry: ["setReturnFocusEl", "setInitialFocus"],
        effects: [
          "trackRenderedElements",
          "trackDismissableElement",
          "trapFocus",
          "preventScroll",
          "hideContentBelow"
        ],
        on: {
          "CONTROLLED.CLOSE": {
            target: "closed",
            actions: ["setFinalFocus"]
          },
          CLOSE: [{
            guard: "isOpenControlled",
            actions: ["invokeOnClose"]
          }, {
            target: "closed",
            actions: ["invokeOnClose", "setFinalFocus"]
          }],
          TOGGLE: [{
            guard: "isOpenControlled",
            actions: ["invokeOnClose"]
          }, {
            target: "closed",
            actions: ["invokeOnClose", "setFinalFocus"]
          }],
          "TRIGGER_VALUE.SET": { actions: ["setTriggerValue"] }
        }
      },
      closed: { on: {
        "CONTROLLED.OPEN": { target: "open" },
        OPEN: [{
          guard: "isOpenControlled",
          actions: ["invokeOnOpen", "setTriggerValue"]
        }, {
          target: "open",
          actions: ["invokeOnOpen", "setTriggerValue"]
        }],
        TOGGLE: [{
          guard: "isOpenControlled",
          actions: ["invokeOnOpen", "setTriggerValue"]
        }, {
          target: "open",
          actions: ["invokeOnOpen", "setTriggerValue"]
        }],
        "TRIGGER_VALUE.SET": { actions: ["setTriggerValue"] }
      } }
    },
    implementations: {
      guards: { isOpenControlled: ({ prop }) => prop("open") != void 0 },
      effects: {
        trackRenderedElements({ context, scope }) {
          return trackRenderedParts({
            getContainerEl: () => getContentEl(scope),
            getRootNode: () => scope.getRootNode(),
            parts: {
              title: () => getTitleEl(scope),
              description: () => getDescriptionEl(scope)
            },
            onChange: (rendered) => context.set("rendered", rendered)
          });
        },
        trackDismissableElement({ scope, send, prop }) {
          const getContentEl$1 = () => getContentEl(scope);
          let restoreFocus = true;
          return trackDismissableElement(getContentEl$1, {
            type: "dialog",
            defer: true,
            getRootNode: scope.getRootNode,
            pointerBlocking: prop("modal"),
            layerStyleTargets: [() => getBackdropEl(scope), () => getPositionerEl(scope)],
            exclude: [getTriggerEl(scope), ...getTriggerEls(scope)].filter(Boolean),
            onInteractOutside(event) {
              prop("onInteractOutside")?.(event);
              if (!prop("closeOnInteractOutside")) event.preventDefault();
              restoreFocus = !(event.detail.focusable || event.detail.contextmenu);
            },
            persistentElements: prop("persistentElements"),
            onFocusOutside: prop("onFocusOutside"),
            onPointerDownOutside: prop("onPointerDownOutside"),
            onRequestDismiss: prop("onRequestDismiss"),
            onEscapeKeyDown(event) {
              prop("onEscapeKeyDown")?.(event);
              if (!prop("closeOnEscape")) event.preventDefault();
            },
            onDismiss() {
              send({
                type: "CLOSE",
                src: "interact-outside",
                restoreFocus
              });
            }
          });
        },
        preventScroll({ scope, prop }) {
          if (!prop("preventScroll")) return;
          return preventBodyScroll(scope.getDoc());
        },
        trapFocus({ scope, prop, context }) {
          if (!prop("trapFocus")) return;
          const contentEl = () => getContentEl(scope);
          return trapFocus(contentEl, {
            preventScroll: true,
            returnFocusOnDeactivate: !!prop("restoreFocus"),
            initialFocus: () => getInitialFocus({
              root: getContentEl(scope),
              getInitialEl: prop("initialFocusEl")
            }),
            setReturnFocus: (el) => getReturnFocusEl(scope, {
              finalFocusEl: prop("finalFocusEl"),
              triggerValue: context.get("triggerValue")
            }) ?? el,
            getShadowRoot: true,
            getRootNode: scope.getRootNode
          });
        },
        hideContentBelow({ scope, prop }) {
          if (!prop("modal")) return;
          const getElements = () => [getContentEl(scope)];
          return ariaHidden(getElements, { defer: true });
        }
      },
      actions: {
        setReturnFocusEl({ refs, scope }) {
          raf(() => refs.set("returnFocusEl", scope.getActiveElement()));
        },
        setFinalFocus({ event, prop, refs, scope, context }) {
          if (prop("trapFocus") || !prop("restoreFocus")) return;
          if ((event.restoreFocus ?? event.previousEvent?.restoreFocus) === false) return;
          const contentEl = getContentEl(scope);
          const returnFocusEl = getReturnFocusEl(scope, {
            finalFocusEl: prop("finalFocusEl"),
            triggerValue: context.get("triggerValue")
          }) ?? refs.get("returnFocusEl");
          raf(() => {
            if (isFocusOutside(scope.getActiveElement(), [contentEl])) return;
            returnFocusEl?.focus({ preventScroll: true });
          });
        },
        setInitialFocus({ prop, scope }) {
          if (prop("trapFocus")) return;
          raf(() => {
            const element = getInitialFocus({
              root: getContentEl(scope),
              getInitialEl: prop("initialFocusEl")
            });
            if (!element) return;
            element.focus({ preventScroll: true });
          });
        },
        invokeOnClose({ prop }) {
          prop("onOpenChange")?.({ open: false });
        },
        invokeOnOpen({ prop }) {
          prop("onOpenChange")?.({ open: true });
        },
        setTriggerValue({ context, event }) {
          if (event.value === void 0) return;
          context.set("triggerValue", event.value);
        },
        toggleVisibility({ prop, send, event }) {
          send({
            type: prop("open") ? "CONTROLLED.OPEN" : "CONTROLLED.CLOSE",
            previousEvent: event
          });
        }
      }
    }
  });

  // node_modules/@zag-js/types/dist/prop-types.mjs
  function createNormalizer(fn) {
    return new Proxy({}, { get(_target, key) {
      if (key === "style") return (props) => {
        return fn({ style: props }).style;
      };
      return fn;
    } });
  }

  // node_modules/@zag-js/combobox/dist/combobox.anatomy.mjs
  var anatomy2 = createAnatomy("combobox").parts("root", "clearTrigger", "content", "control", "input", "item", "itemGroup", "itemGroupLabel", "itemIndicator", "itemText", "label", "list", "positioner", "trigger");
  var parts2 = anatomy2.build();

  // node_modules/@zag-js/collection/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/typeof.mjs
  function _typeof3(o) {
    "@babel/helpers - typeof";
    return _typeof3 = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o2) {
      return typeof o2;
    } : function(o2) {
      return o2 && "function" == typeof Symbol && o2.constructor === Symbol && o2 !== Symbol.prototype ? "symbol" : typeof o2;
    }, _typeof3(o);
  }

  // node_modules/@zag-js/collection/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPrimitive.mjs
  function toPrimitive3(t, e) {
    if ("object" != _typeof3(t) || !t) return t;
    var r;
    if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
      var i = r.call(t, e || "default");
      if ("object" != _typeof3(i)) return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return ("string" === e ? String : Number)(t);
  }

  // node_modules/@zag-js/collection/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPropertyKey.mjs
  function toPropertyKey3(t) {
    var i = toPrimitive3(t, "string");
    return "symbol" == _typeof3(i) ? i : i + "";
  }

  // node_modules/@zag-js/collection/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/defineProperty.mjs
  function _defineProperty3(e, r, t) {
    return (r = toPropertyKey3(r)) in e ? Object.defineProperty(e, r, {
      value: t,
      enumerable: true,
      configurable: true,
      writable: true
    }) : e[r] = t, e;
  }

  // node_modules/@zag-js/collection/dist/list-collection.mjs
  var _Symbol$iterator;
  var fallback = {
    itemToValue(item) {
      if (typeof item === "string") return item;
      if (isObject2(item) && hasProp(item, "value")) return item.value;
      return "";
    },
    itemToString(item) {
      if (typeof item === "string") return item;
      if (isObject2(item) && hasProp(item, "label")) return item.label;
      return fallback.itemToValue(item);
    },
    isItemDisabled(item) {
      if (isObject2(item) && hasProp(item, "disabled")) return !!item.disabled;
      return false;
    }
  };
  var MAP_SCAN_PASSES = 2;
  _Symbol$iterator = Symbol.iterator;
  var ListCollection = class ListCollection2 {
    constructor(options) {
      this.options = options;
      _defineProperty3(
        this,
        /**
        * The items in the collection. Treat as immutable.
        */
        "items",
        void 0
      );
      _defineProperty3(this, "indexMap", null);
      _defineProperty3(this, "orderedItems", null);
      _defineProperty3(this, "cacheSource", null);
      _defineProperty3(this, "scannedCount", 0);
      _defineProperty3(
        this,
        /**
        * Copy the collection
        */
        "copy",
        (items) => {
          return this.createCollection(items ?? [...this.items]);
        }
      );
      _defineProperty3(
        this,
        /**
        * Check if the collection is equal to another collection
        */
        "isEqual",
        (other) => {
          return isEqual2(this.items, other.items);
        }
      );
      _defineProperty3(
        this,
        /**
        * Function to update the collection items
        */
        "setItems",
        (items) => {
          return this.copy(items);
        }
      );
      _defineProperty3(
        this,
        /**
        * Returns all the values in the collection
        */
        "getValues",
        (items = this.items) => {
          const values = [];
          for (const item of items) {
            const value = this.getItemValue(item);
            if (value != null) values.push(value);
          }
          return values;
        }
      );
      _defineProperty3(
        this,
        /**
        * Get the item based on its value
        */
        "find",
        (value) => {
          if (value == null) return null;
          const index = this.indexOf(value);
          return index !== -1 ? this.at(index) : null;
        }
      );
      _defineProperty3(
        this,
        /**
        * Get the items based on its values
        */
        "findMany",
        (values) => {
          const result = [];
          for (const value of values) {
            const item = this.find(value);
            if (item != null) result.push(item);
          }
          return result;
        }
      );
      _defineProperty3(
        this,
        /**
        * Get the item based on its index
        */
        "at",
        (index) => {
          if (!this.isGrouped()) return this.items[index] ?? null;
          return this.getOrderedItems()[index] ?? null;
        }
      );
      _defineProperty3(this, "sortFn", (valueA, valueB) => {
        const indexA = this.indexOf(valueA);
        const indexB = this.indexOf(valueB);
        return (indexA ?? 0) - (indexB ?? 0);
      });
      _defineProperty3(
        this,
        /**
        * Sort the values based on their index
        */
        "sort",
        (values) => {
          return [...values].sort(this.sortFn.bind(this));
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert an item to a value
        */
        "getItemValue",
        (item) => {
          if (item == null) return null;
          return this.options.itemToValue?.(item) ?? fallback.itemToValue(item);
        }
      );
      _defineProperty3(
        this,
        /**
        * Whether an item is disabled
        */
        "getItemDisabled",
        (item) => {
          if (item == null) return false;
          return this.options.isItemDisabled?.(item) ?? fallback.isItemDisabled(item);
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert an item to a string
        */
        "stringifyItem",
        (item) => {
          if (item == null) return null;
          return this.options.itemToString?.(item) ?? fallback.itemToString(item);
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert a value to a string
        */
        "stringify",
        (value) => {
          if (value == null) return null;
          return this.stringifyItem(this.find(value));
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert an array of items to a string
        */
        "stringifyItems",
        (items, separator = ", ") => {
          const strs = [];
          for (const item of items) {
            const str = this.stringifyItem(item);
            if (str != null) strs.push(str);
          }
          return strs.join(separator);
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert an array of items to a string
        */
        "stringifyMany",
        (value, separator) => {
          return this.stringifyItems(this.findMany(value), separator);
        }
      );
      _defineProperty3(
        this,
        /**
        * Whether the collection has a value
        */
        "has",
        (value) => {
          return this.indexOf(value) !== -1;
        }
      );
      _defineProperty3(
        this,
        /**
        * Whether the collection has an item
        */
        "hasItem",
        (item) => {
          if (item == null) return false;
          return this.has(this.getItemValue(item));
        }
      );
      _defineProperty3(
        this,
        /**
        * Group items by the groupBy function provided in options
        * Returns an array of [groupKey, items] tuples
        */
        "group",
        () => {
          const { groupBy, groupSort } = this.options;
          if (!groupBy) return [["", [...this.items]]];
          const groups = /* @__PURE__ */ new Map();
          this.items.forEach((item, index) => {
            const groupKey = groupBy(item, index);
            if (!groups.has(groupKey)) groups.set(groupKey, []);
            groups.get(groupKey).push(item);
          });
          let entries = Array.from(groups.entries());
          if (groupSort) entries.sort(([a], [b]) => {
            if (typeof groupSort === "function") return groupSort(a, b);
            if (Array.isArray(groupSort)) {
              const indexA = groupSort.indexOf(a);
              const indexB = groupSort.indexOf(b);
              if (indexA === -1) return 1;
              if (indexB === -1) return -1;
              return indexA - indexB;
            }
            if (groupSort === "asc") return a.localeCompare(b);
            if (groupSort === "desc") return b.localeCompare(a);
            return 0;
          });
          return entries;
        }
      );
      _defineProperty3(
        this,
        /**
        * Returns the next value in the collection
        */
        "getNextValue",
        (value, step = 1, clamp2 = false) => {
          let index = this.indexOf(value);
          if (index === -1) return null;
          index = clamp2 ? Math.min(index + step, this.size - 1) : index + step;
          while (index <= this.size && this.getItemDisabled(this.at(index))) index++;
          return this.getItemValue(this.at(index));
        }
      );
      _defineProperty3(
        this,
        /**
        * Returns the previous value in the collection
        */
        "getPreviousValue",
        (value, step = 1, clamp2 = false) => {
          let index = this.indexOf(value);
          if (index === -1) return null;
          index = clamp2 ? Math.max(index - step, 0) : index - step;
          while (index >= 0 && this.getItemDisabled(this.at(index))) index--;
          return this.getItemValue(this.at(index));
        }
      );
      _defineProperty3(
        this,
        /**
        * Get the index of an item based on its key
        */
        "indexOf",
        (value) => {
          if (value == null) return -1;
          this.syncCache();
          if (!this.indexMap && !this.isGrouped() && this.scannedCount < this.items.length * MAP_SCAN_PASSES) {
            const index = this.getItemIndex(value);
            this.scannedCount += index === -1 ? this.items.length : index + 1;
            return index;
          }
          if (!this.indexMap) {
            const map = /* @__PURE__ */ new Map();
            const items = this.getOrderedItems();
            for (let i = 0; i < items.length; i++) {
              const itemValue = this.getItemValue(items[i]);
              if (itemValue != null && !map.has(itemValue)) map.set(itemValue, i);
            }
            this.indexMap = map;
          }
          return this.indexMap.get(value) ?? -1;
        }
      );
      _defineProperty3(this, "getByText", (text, current) => {
        const currentIndex = current != null ? this.indexOf(current) : -1;
        const isSingleKey = text.length === 1;
        const items = this.getOrderedItems();
        for (let i = 0; i < items.length; i++) {
          const item = items[(currentIndex + i + 1) % items.length];
          if (isSingleKey && this.getItemValue(item) === current) continue;
          if (this.getItemDisabled(item)) continue;
          if (match2(this.stringifyItem(item), text)) return item;
        }
      });
      _defineProperty3(
        this,
        /**
        * Search for a value based on a query
        */
        "search",
        (queryString, options2) => {
          const { state: state2, currentValue, timeout = 350 } = options2;
          const search = state2.keysSoFar + queryString;
          const query2 = search.length > 1 && Array.from(search).every((char) => char === search[0]) ? search[0] : search;
          const item = this.getByText(query2, currentValue);
          const value = this.getItemValue(item);
          function cleanup() {
            clearTimeout(state2.timer);
            state2.timer = -1;
          }
          function update(value2) {
            state2.keysSoFar = value2;
            cleanup();
            if (value2 !== "") state2.timer = +setTimeout(() => {
              update("");
              cleanup();
            }, timeout);
          }
          update(search);
          return value;
        }
      );
      _defineProperty3(
        this,
        /**
        * Update an item in the collection
        */
        "update",
        (value, item) => {
          let index = this.getItemIndex(value);
          if (index === -1) return this.unchanged();
          return this.copy([
            ...this.items.slice(0, index),
            item,
            ...this.items.slice(index + 1)
          ]);
        }
      );
      _defineProperty3(
        this,
        /**
        * Update an item in the collection if it exists, otherwise append it
        */
        "upsert",
        (value, item, mode = "append") => {
          let index = this.getItemIndex(value);
          if (index === -1) return (mode === "append" ? this.append : this.prepend)(item);
          return this.copy([
            ...this.items.slice(0, index),
            item,
            ...this.items.slice(index + 1)
          ]);
        }
      );
      _defineProperty3(
        this,
        /**
        * Insert items at a specific index
        */
        "insert",
        (index, ...items) => {
          return this.copy(insert(this.items, index, ...items));
        }
      );
      _defineProperty3(
        this,
        /**
        * Insert items before a specific value
        */
        "insertBefore",
        (value, ...items) => {
          let toIndex = this.getItemIndex(value);
          if (toIndex === -1) {
            if (this.items.length === 0) toIndex = 0;
            else return this.unchanged();
          }
          return this.copy(insert(this.items, toIndex, ...items));
        }
      );
      _defineProperty3(
        this,
        /**
        * Insert items after a specific value
        */
        "insertAfter",
        (value, ...items) => {
          let toIndex = this.getItemIndex(value);
          if (toIndex === -1) {
            if (this.items.length === 0) toIndex = 0;
            else return this.unchanged();
          }
          return this.copy(insert(this.items, toIndex + 1, ...items));
        }
      );
      _defineProperty3(
        this,
        /**
        * Prepend items to the collection
        */
        "prepend",
        (...items) => {
          return this.copy(insert(this.items, 0, ...items));
        }
      );
      _defineProperty3(
        this,
        /**
        * Append items to the collection
        */
        "append",
        (...items) => {
          return this.copy(insert(this.items, this.items.length, ...items));
        }
      );
      _defineProperty3(
        this,
        /**
        * Filter the collection
        */
        "filter",
        (fn) => {
          const filteredItems = this.items.filter((item, index) => fn(this.stringifyItem(item), index, item));
          return this.copy(filteredItems);
        }
      );
      _defineProperty3(
        this,
        /**
        * Remove items from the collection
        */
        "remove",
        (...itemsOrValues) => {
          const values = itemsOrValues.map((itemOrValue) => typeof itemOrValue === "string" ? itemOrValue : this.getItemValue(itemOrValue));
          return this.copy(this.items.filter((item) => {
            const value = this.getItemValue(item);
            if (value == null) return false;
            return !values.includes(value);
          }));
        }
      );
      _defineProperty3(
        this,
        /**
        * Move an item to a specific index in `items` (source order)
        */
        "move",
        (value, toIndex) => {
          const fromIndex = this.getItemIndex(value);
          if (fromIndex === -1) return this.unchanged();
          return this.copy(move(this.items, [fromIndex], toIndex));
        }
      );
      _defineProperty3(
        this,
        /**
        * Move items before a specific value
        */
        "moveBefore",
        (value, ...values) => {
          const toIndex = this.getItemIndex(value);
          if (toIndex === -1) return this.unchanged();
          const indices = values.map((v) => this.getItemIndex(v)).sort((a, b) => a - b);
          return this.copy(move(this.items, indices, toIndex));
        }
      );
      _defineProperty3(
        this,
        /**
        * Move items after a specific value
        */
        "moveAfter",
        (value, ...values) => {
          const toIndex = this.getItemIndex(value);
          if (toIndex === -1) return this.unchanged();
          const indices = values.map((v) => this.getItemIndex(v)).sort((a, b) => a - b);
          return this.copy(move(this.items, indices, toIndex + 1));
        }
      );
      _defineProperty3(
        this,
        /**
        * Reorder items
        */
        "reorder",
        (fromIndex, toIndex) => {
          return this.copy(move(this.items, [fromIndex], toIndex));
        }
      );
      _defineProperty3(
        this,
        /**
        * Compare two values
        */
        "compareValue",
        (a, b) => {
          const indexA = this.indexOf(a);
          const indexB = this.indexOf(b);
          if (indexA < indexB) return -1;
          if (indexA > indexB) return 1;
          return 0;
        }
      );
      _defineProperty3(this, "range", (from, to) => {
        let keys2 = [];
        let key = from;
        while (key != null) {
          if (this.find(key)) keys2.push(key);
          if (key === to) return keys2;
          key = this.getNextValue(key);
        }
        return [];
      });
      _defineProperty3(
        this,
        /**
        * Get the range of values between two values
        */
        "getValueRange",
        (from, to) => {
          if (from && to) {
            if (this.compareValue(from, to) <= 0) return this.range(from, to);
            return this.range(to, from);
          }
          return [];
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert the collection to a string
        */
        "toString",
        () => {
          let result = "";
          for (const item of this.items) {
            const itemString = [
              this.getItemValue(item),
              this.stringifyItem(item),
              this.getItemDisabled(item)
            ].filter(Boolean).join(":");
            result += itemString + ",";
          }
          return result;
        }
      );
      _defineProperty3(
        this,
        /**
        * Convert the collection to a JSON object
        */
        "toJSON",
        () => {
          return {
            size: this.size,
            first: this.firstValue,
            last: this.lastValue
          };
        }
      );
      this.items = [...options.items];
    }
    unchanged() {
      return this;
    }
    /**
    * Creates the collection returned by `copy` and the mutation methods.
    */
    createCollection(items) {
      return new ListCollection2({
        ...this.options,
        items
      });
    }
    isGrouped() {
      return !!(this.options.groupBy || this.options.groupSort);
    }
    syncCache() {
      if (this.cacheSource === this.items) return;
      this.cacheSource = this.items;
      this.indexMap = null;
      this.orderedItems = null;
      this.scannedCount = 0;
    }
    getOrderedItems() {
      if (!this.isGrouped()) return this.items;
      this.syncCache();
      if (!this.orderedItems) {
        const ordered = [];
        for (const [, items] of this.group()) for (const item of items) ordered.push(item);
        this.orderedItems = ordered;
      }
      return this.orderedItems;
    }
    /**
    * Returns the number of items in the collection
    */
    get size() {
      return this.items.length;
    }
    /**
    * Returns the first value in the collection
    */
    get firstValue() {
      let index = 0;
      while (this.getItemDisabled(this.at(index))) index++;
      return this.getItemValue(this.at(index));
    }
    /**
    * Returns the last value in the collection
    */
    get lastValue() {
      let index = this.size - 1;
      while (this.getItemDisabled(this.at(index))) index--;
      return this.getItemValue(this.at(index));
    }
    getItemIndex(value) {
      return this.items.findIndex((item) => this.getItemValue(item) === value);
    }
    *[_Symbol$iterator]() {
      yield* this.items;
    }
  };
  var match2 = (label, query2) => {
    return !!label?.toLowerCase().startsWith(query2.toLowerCase());
  };
  function insert(items, index, ...values) {
    return [
      ...items.slice(0, index),
      ...values,
      ...items.slice(index)
    ];
  }
  function move(items, indices, toIndex) {
    indices = [...indices].sort((a, b) => a - b);
    const itemsToMove = indices.map((i) => items[i]);
    for (let i = indices.length - 1; i >= 0; i--) items = [...items.slice(0, indices[i]), ...items.slice(indices[i] + 1)];
    toIndex = Math.max(0, toIndex - indices.filter((i) => i < toIndex).length);
    return [
      ...items.slice(0, toIndex),
      ...itemsToMove,
      ...items.slice(toIndex)
    ];
  }

  // node_modules/@zag-js/collection/dist/selection-map.mjs
  function resolveSelectedItems({ values, collection: collection2, selectedItemMap }) {
    const result = [];
    for (const value of values) {
      const item = collection2.find(value) ?? selectedItemMap.get(value);
      if (item != null) result.push(item);
    }
    return result;
  }
  function updateSelectedItemMap({ selectedItemMap, values, selectedItems, collection: collection2 }) {
    const nextMap = new Map(selectedItemMap);
    for (const item of selectedItems) {
      const value = collection2.getItemValue(item);
      if (value != null) nextMap.set(value, item);
    }
    const allowedValues = new Set(values);
    for (const value of nextMap.keys()) if (!allowedValues.has(value)) nextMap.delete(value);
    return nextMap;
  }
  function deriveSelectionState({ values, collection: collection2, selectedItemMap }) {
    const selectedItems = resolveSelectedItems({
      values,
      collection: collection2,
      selectedItemMap
    });
    return {
      selectedItems,
      nextSelectedItemMap: updateSelectedItemMap({
        selectedItemMap,
        values,
        selectedItems,
        collection: collection2
      })
    };
  }
  function createSelectedItemMap({ selectedItems, collection: collection2 }) {
    return updateSelectedItemMap({
      selectedItemMap: /* @__PURE__ */ new Map(),
      values: selectedItems.map((item) => collection2.getItemValue(item)).filter(Boolean),
      selectedItems,
      collection: collection2
    });
  }

  // node_modules/@zag-js/combobox/dist/combobox.collection.mjs
  var collection = (options) => {
    return new ListCollection(options);
  };
  collection.empty = () => {
    return new ListCollection({ items: [] });
  };

  // node_modules/@zag-js/focus-visible/dist/index.mjs
  function isValidKey(e) {
    return !(e.metaKey || !isMac() && e.altKey || e.ctrlKey || e.key === "Control" || e.key === "Shift" || e.key === "Meta");
  }
  var nonTextInputTypes = /* @__PURE__ */ new Set([
    "checkbox",
    "radio",
    "range",
    "color",
    "file",
    "image",
    "button",
    "submit",
    "reset"
  ]);
  var interactiveContentSelector = [
    "a[href]",
    "audio[controls]",
    "button",
    "details",
    "embed",
    "iframe",
    "img[controls]",
    "img[usemap]",
    "input",
    "select",
    "textarea",
    "video[controls]"
  ].join(",");
  function isKeyboardFocusEvent(isTextInput, modality, e) {
    const eventTarget = e ? getEventTarget(e) : null;
    const doc = getDocument(eventTarget);
    const win = getWindow(eventTarget);
    const activeElement = getActiveElement(doc);
    isTextInput = isTextInput || activeElement instanceof win.HTMLInputElement && !nonTextInputTypes.has(activeElement?.type) || activeElement instanceof win.HTMLTextAreaElement || activeElement instanceof win.HTMLElement && activeElement.isContentEditable;
    return !(isTextInput && modality === "keyboard" && e instanceof win.KeyboardEvent && !Reflect.has(FOCUS_VISIBLE_INPUT_KEYS, e.key));
  }
  var currentModality = null;
  var changeHandlers = /* @__PURE__ */ new Set();
  var listenerMap = /* @__PURE__ */ new Map();
  var hasEventBeforeFocus = false;
  var pendingLabelControl = null;
  var hasBlurredWindowRecently = false;
  var lastPointerPosition = null;
  var FOCUS_VISIBLE_INPUT_KEYS = {
    Tab: true,
    Escape: true
  };
  function triggerChangeHandlers(modality, e) {
    for (let handler of changeHandlers) handler(modality, e);
  }
  function handleKeyboardEvent(e) {
    pendingLabelControl = null;
    hasEventBeforeFocus = true;
    if (isValidKey(e)) {
      currentModality = "keyboard";
      triggerChangeHandlers("keyboard", e);
    }
  }
  function handlePointerEvent(e) {
    if ((e.type === "pointermove" || e.type === "mousemove") && e.isTrusted && lastPointerPosition?.x === e.clientX && lastPointerPosition?.y === e.clientY) return;
    lastPointerPosition = {
      x: e.clientX,
      y: e.clientY
    };
    currentModality = "pointer";
    if (e.type === "mousedown" || e.type === "pointerdown") {
      pendingLabelControl = null;
      hasEventBeforeFocus = true;
      triggerChangeHandlers("pointer", e);
    }
  }
  function handleClickEvent(e) {
    if (isVirtualClick(e)) {
      pendingLabelControl = null;
      hasEventBeforeFocus = true;
      currentModality = "virtual";
      return;
    }
    pendingLabelControl = null;
    const target = getEventTarget(e);
    const label = target?.closest("label");
    const control = label?.control;
    if (!label || !control || control.matches(":disabled")) return;
    const interactive = target?.closest(interactiveContentSelector);
    if (interactive && label.contains(interactive) && interactive !== control) return;
    if (control !== getActiveElement(label.ownerDocument)) pendingLabelControl = control;
  }
  function handleFocusEvent(e) {
    const target = getEventTarget(e);
    const isLabelActivationFocus = target === pendingLabelControl;
    if (target === getWindow(target) || target === getDocument(target) || !e.isTrusted) return;
    if (!hasEventBeforeFocus && !isLabelActivationFocus && !hasBlurredWindowRecently) {
      currentModality = "virtual";
      triggerChangeHandlers("virtual", e);
    }
    hasEventBeforeFocus = false;
    pendingLabelControl = null;
    hasBlurredWindowRecently = false;
  }
  function handleWindowBlur() {
    hasEventBeforeFocus = false;
    pendingLabelControl = null;
    hasBlurredWindowRecently = true;
  }
  function readPrototypeFocus(proto) {
    try {
      return proto.focus;
    } catch {
      return;
    }
  }
  function patchFocusMethod(win) {
    const proto = win.HTMLElement.prototype;
    try {
      let patchedFocus = function() {
        hasEventBeforeFocus = true;
        (nativeFocus ?? getFocus.call(this)).apply(this, arguments);
      };
      const nativeFocus = readPrototypeFocus(proto);
      const descriptor = nativeFocus ? void 0 : Object.getOwnPropertyDescriptor(proto, "focus");
      const getFocus = descriptor?.get;
      if (!nativeFocus && !getFocus) return { focus: void 0 };
      Object.defineProperty(win.HTMLElement.prototype, "focus", {
        configurable: true,
        writable: true,
        value: patchedFocus
      });
      return {
        focus: nativeFocus,
        descriptor
      };
    } catch {
      return { focus: void 0 };
    }
  }
  function setupGlobalFocusEvents(root) {
    if (typeof window === "undefined" || listenerMap.get(getWindow(root))) return;
    const win = getWindow(root);
    const doc = getDocument(root);
    const focusData = patchFocusMethod(win);
    doc.addEventListener("keydown", handleKeyboardEvent, true);
    doc.addEventListener("keyup", handleKeyboardEvent, true);
    doc.addEventListener("click", handleClickEvent, true);
    win.addEventListener("focus", handleFocusEvent, true);
    win.addEventListener("blur", handleWindowBlur, false);
    if (typeof win.PointerEvent !== "undefined") {
      doc.addEventListener("pointerdown", handlePointerEvent, true);
      doc.addEventListener("pointermove", handlePointerEvent, true);
      doc.addEventListener("pointerup", handlePointerEvent, true);
    } else {
      doc.addEventListener("mousedown", handlePointerEvent, true);
      doc.addEventListener("mousemove", handlePointerEvent, true);
      doc.addEventListener("mouseup", handlePointerEvent, true);
    }
    win.addEventListener("beforeunload", () => {
      tearDownWindowFocusTracking(root);
    }, { once: true });
    listenerMap.set(win, focusData);
  }
  var tearDownWindowFocusTracking = (root, loadListener) => {
    const win = getWindow(root);
    const doc = getDocument(root);
    if (loadListener) doc.removeEventListener("DOMContentLoaded", loadListener);
    const listenerData = listenerMap.get(win);
    if (!listenerData) return;
    if (listenerData.focus || listenerData.descriptor) try {
      Object.defineProperty(win.HTMLElement.prototype, "focus", listenerData.descriptor ?? {
        configurable: true,
        writable: true,
        value: listenerData.focus
      });
    } catch {
    }
    doc.removeEventListener("keydown", handleKeyboardEvent, true);
    doc.removeEventListener("keyup", handleKeyboardEvent, true);
    doc.removeEventListener("click", handleClickEvent, true);
    win.removeEventListener("focus", handleFocusEvent, true);
    win.removeEventListener("blur", handleWindowBlur, false);
    if (typeof win.PointerEvent !== "undefined") {
      doc.removeEventListener("pointerdown", handlePointerEvent, true);
      doc.removeEventListener("pointermove", handlePointerEvent, true);
      doc.removeEventListener("pointerup", handlePointerEvent, true);
    } else {
      doc.removeEventListener("mousedown", handlePointerEvent, true);
      doc.removeEventListener("mousemove", handlePointerEvent, true);
      doc.removeEventListener("mouseup", handlePointerEvent, true);
    }
    listenerMap.delete(win);
  };
  function getInteractionModality() {
    return currentModality;
  }
  function setInteractionModality(modality) {
    currentModality = modality;
    triggerChangeHandlers(modality, null);
  }
  function isFocusVisible() {
    return currentModality === "keyboard" || currentModality === "virtual";
  }
  function trackFocusVisible(props = {}) {
    const { isTextInput, autoFocus, onChange, root } = props;
    setupGlobalFocusEvents(root);
    onChange?.({
      isFocusVisible: autoFocus || isFocusVisible(),
      modality: currentModality
    });
    const handler = (modality, e) => {
      if (!isKeyboardFocusEvent(!!isTextInput, modality, e)) return;
      onChange?.({
        isFocusVisible: isFocusVisible(),
        modality
      });
    };
    changeHandlers.add(handler);
    return () => {
      changeHandlers.delete(handler);
    };
  }

  // node_modules/@floating-ui/utils/dist/floating-ui.utils.mjs
  var sides = ["top", "right", "bottom", "left"];
  var min2 = Math.min;
  var max2 = Math.max;
  var round2 = Math.round;
  var floor2 = Math.floor;
  var createCoords = (v) => ({
    x: v,
    y: v
  });
  var oppositeSideMap = {
    left: "right",
    right: "left",
    bottom: "top",
    top: "bottom"
  };
  function clamp(start, value, end) {
    return max2(start, min2(value, end));
  }
  function evaluate(value, param) {
    return typeof value === "function" ? value(param) : value;
  }
  function getSide(placement) {
    return placement.split("-")[0];
  }
  function getAlignment(placement) {
    return placement.split("-")[1];
  }
  function getOppositeAxis(axis) {
    return axis === "x" ? "y" : "x";
  }
  function getAxisLength(axis) {
    return axis === "y" ? "height" : "width";
  }
  function getSideAxis(placement) {
    const firstChar = placement[0];
    return firstChar === "t" || firstChar === "b" ? "y" : "x";
  }
  function getAlignmentAxis(placement) {
    return getOppositeAxis(getSideAxis(placement));
  }
  function getAlignmentSides(placement, rects, rtl) {
    if (rtl === void 0) {
      rtl = false;
    }
    const alignment = getAlignment(placement);
    const alignmentAxis = getAlignmentAxis(placement);
    const length = getAxisLength(alignmentAxis);
    let mainAlignmentSide = alignmentAxis === "x" ? alignment === (rtl ? "end" : "start") ? "right" : "left" : alignment === "start" ? "bottom" : "top";
    if (rects.reference[length] > rects.floating[length]) {
      mainAlignmentSide = getOppositePlacement(mainAlignmentSide);
    }
    return [mainAlignmentSide, getOppositePlacement(mainAlignmentSide)];
  }
  function getExpandedPlacements(placement) {
    const oppositePlacement = getOppositePlacement(placement);
    return [getOppositeAlignmentPlacement(placement), oppositePlacement, getOppositeAlignmentPlacement(oppositePlacement)];
  }
  function getOppositeAlignmentPlacement(placement) {
    return placement.includes("start") ? placement.replace("start", "end") : placement.replace("end", "start");
  }
  function getSideList(placement, isStart, rtl) {
    if (getSideAxis(placement) === "y") {
      return isStart !== !!rtl ? ["left", "right"] : ["right", "left"];
    }
    return isStart ? ["top", "bottom"] : ["bottom", "top"];
  }
  function getOppositeAxisPlacements(placement, flipAlignment, direction, rtl) {
    const alignment = getAlignment(placement);
    let list = getSideList(placement, direction === "start", rtl);
    if (alignment) {
      list = list.map((side) => side + "-" + alignment);
      if (flipAlignment) {
        list = list.concat(list.map(getOppositeAlignmentPlacement));
      }
    }
    return list;
  }
  function getOppositePlacement(placement) {
    const side = getSide(placement);
    return oppositeSideMap[side] + placement.slice(side.length);
  }
  function expandPaddingObject(padding) {
    var _padding$top, _padding$right, _padding$bottom, _padding$left;
    return {
      top: (_padding$top = padding.top) != null ? _padding$top : 0,
      right: (_padding$right = padding.right) != null ? _padding$right : 0,
      bottom: (_padding$bottom = padding.bottom) != null ? _padding$bottom : 0,
      left: (_padding$left = padding.left) != null ? _padding$left : 0
    };
  }
  function getPaddingObject(padding) {
    return typeof padding !== "number" ? expandPaddingObject(padding) : {
      top: padding,
      right: padding,
      bottom: padding,
      left: padding
    };
  }
  function rectToClientRect(rect) {
    const {
      x,
      y,
      width,
      height
    } = rect;
    return {
      width,
      height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      x,
      y
    };
  }

  // node_modules/@floating-ui/core/dist/floating-ui.core.mjs
  function computeCoordsFromPlacement(_ref, placement, rtl) {
    let {
      reference,
      floating
    } = _ref;
    const sideAxis = getSideAxis(placement);
    const alignmentAxis = getAlignmentAxis(placement);
    const sideLength = getAxisLength(sideAxis);
    const alignLength = getAxisLength(alignmentAxis);
    const side = getSide(placement);
    const alignment = getAlignment(placement);
    const commonAlign = reference[alignLength] / 2 - floating[alignLength] / 2;
    return {
      [sideAxis]: side === "top" || side === "left" ? reference[sideAxis] - floating[sideLength] : reference[sideAxis] + reference[sideLength],
      [alignmentAxis]: reference[alignmentAxis] + reference[alignLength] / 2 - floating[alignLength] / 2 + (alignment ? commonAlign * (alignment === "end" ? 1 : -1) * (rtl && sideAxis === "y" ? -1 : 1) : 0)
    };
  }
  async function detectOverflow(state2, options) {
    var _await$platform$isEle;
    if (options === void 0) {
      options = {};
    }
    const {
      x,
      y,
      platform: platform2,
      rects,
      elements,
      strategy
    } = state2;
    const {
      boundary = "clippingAncestors",
      rootBoundary = "viewport",
      elementContext = "floating",
      altBoundary = false,
      padding = 0
    } = evaluate(options, state2);
    const paddingObject = getPaddingObject(padding);
    const altContext = elementContext === "floating" ? "reference" : "floating";
    const element = elements[altBoundary ? altContext : elementContext];
    const clippingClientRect = rectToClientRect(await platform2.getClippingRect({
      element: ((_await$platform$isEle = await (platform2.isElement == null ? void 0 : platform2.isElement(element))) != null ? _await$platform$isEle : true) ? element : element.contextElement || await (platform2.getDocumentElement == null ? void 0 : platform2.getDocumentElement(elements.floating)),
      boundary,
      rootBoundary,
      strategy
    }));
    const rect = elementContext === "floating" ? {
      x,
      y,
      width: rects.floating.width,
      height: rects.floating.height
    } : rects.reference;
    const offsetParent = await (platform2.getOffsetParent == null ? void 0 : platform2.getOffsetParent(elements.floating));
    const elementClientRect = rectToClientRect(platform2.convertOffsetParentRelativeRectToViewportRelativeRect ? await platform2.convertOffsetParentRelativeRectToViewportRelativeRect({
      elements,
      rect,
      offsetParent,
      strategy
    }) : rect);
    const scaleX = rect.width ? elementClientRect.width / rect.width : 0;
    const scaleY = rect.height ? elementClientRect.height / rect.height : 0;
    const offsetScale = await (platform2.isElement == null ? void 0 : platform2.isElement(offsetParent)) && await (platform2.getScale == null ? void 0 : platform2.getScale(offsetParent)) || {
      x: scaleX || scaleY || 1,
      y: scaleY || scaleX || 1
    };
    return {
      top: (clippingClientRect.top - elementClientRect.top + paddingObject.top) / offsetScale.y,
      bottom: (elementClientRect.bottom - clippingClientRect.bottom + paddingObject.bottom) / offsetScale.y,
      left: (clippingClientRect.left - elementClientRect.left + paddingObject.left) / offsetScale.x,
      right: (elementClientRect.right - clippingClientRect.right + paddingObject.right) / offsetScale.x
    };
  }
  var MAX_RESET_COUNT = 50;
  var computePosition = async (reference, floating, config) => {
    const {
      placement = "bottom",
      strategy = "absolute",
      middleware = [],
      platform: platform2
    } = config;
    const platformWithDetectOverflow = platform2.detectOverflow ? platform2 : {
      ...platform2,
      detectOverflow
    };
    const rtl = await (platform2.isRTL == null ? void 0 : platform2.isRTL(floating));
    let rects = await platform2.getElementRects({
      reference,
      floating,
      strategy
    });
    let {
      x,
      y
    } = computeCoordsFromPlacement(rects, placement, rtl);
    let statefulPlacement = placement;
    let resetCount = 0;
    const middlewareData = {};
    for (let i = 0; i < middleware.length; i++) {
      const currentMiddleware = middleware[i];
      if (!currentMiddleware) {
        continue;
      }
      const {
        name,
        fn
      } = currentMiddleware;
      const {
        x: nextX,
        y: nextY,
        data,
        reset
      } = await fn({
        x,
        y,
        initialPlacement: placement,
        placement: statefulPlacement,
        strategy,
        middlewareData,
        rects,
        platform: platformWithDetectOverflow,
        elements: {
          reference,
          floating
        }
      });
      x = nextX != null ? nextX : x;
      y = nextY != null ? nextY : y;
      middlewareData[name] = {
        ...middlewareData[name],
        ...data
      };
      if (reset && resetCount < MAX_RESET_COUNT) {
        resetCount++;
        if (typeof reset === "object") {
          if (reset.placement) {
            statefulPlacement = reset.placement;
          }
          if (reset.rects) {
            rects = reset.rects === true ? await platform2.getElementRects({
              reference,
              floating,
              strategy
            }) : reset.rects;
          }
          ({
            x,
            y
          } = computeCoordsFromPlacement(rects, statefulPlacement, rtl));
        }
        i = -1;
      }
    }
    return {
      x,
      y,
      placement: statefulPlacement,
      strategy,
      middlewareData
    };
  };
  var arrow = (options) => ({
    name: "arrow",
    options,
    async fn(state2) {
      const {
        placement,
        rects,
        platform: platform2,
        elements,
        middlewareData
      } = state2;
      const {
        element,
        padding = 0
      } = evaluate(options, state2) || {};
      if (element == null) {
        return {};
      }
      const paddingObject = getPaddingObject(padding);
      const axis = getAlignmentAxis(placement);
      const length = getAxisLength(axis);
      const arrowDimensions = await platform2.getDimensions(element);
      const isYAxis = axis === "y";
      const minProp = isYAxis ? "top" : "left";
      const maxProp = isYAxis ? "bottom" : "right";
      const clientProp = isYAxis ? "clientHeight" : "clientWidth";
      const endDiff = rects.reference[length] + rects.reference[axis] - state2[axis] - rects.floating[length];
      const startDiff = state2[axis] - rects.reference[axis];
      const arrowOffsetParent = await (platform2.getOffsetParent == null ? void 0 : platform2.getOffsetParent(element));
      let clientSize = arrowOffsetParent ? arrowOffsetParent[clientProp] : 0;
      if (!clientSize || !await (platform2.isElement == null ? void 0 : platform2.isElement(arrowOffsetParent))) {
        clientSize = elements.floating[clientProp] || rects.floating[length];
      }
      const centerToReference = endDiff / 2 - startDiff / 2;
      const largestPossiblePadding = clientSize / 2 - arrowDimensions[length] / 2 - 1;
      const minPadding = min2(paddingObject[minProp], largestPossiblePadding);
      const maxPadding = min2(paddingObject[maxProp], largestPossiblePadding);
      const max3 = clientSize - arrowDimensions[length] - maxPadding;
      const center = clientSize / 2 - arrowDimensions[length] / 2 + centerToReference;
      const offset3 = clamp(minPadding, center, max3);
      const shouldAddOffset = !middlewareData.arrow && getAlignment(placement) != null && center !== offset3 && rects.reference[length] / 2 - (center < minPadding ? minPadding : maxPadding) - arrowDimensions[length] / 2 < 0;
      const alignmentOffset = shouldAddOffset ? center < minPadding ? center - minPadding : center - max3 : 0;
      return {
        [axis]: state2[axis] + alignmentOffset,
        data: {
          [axis]: offset3,
          centerOffset: center - offset3 - alignmentOffset,
          ...shouldAddOffset && {
            alignmentOffset
          }
        },
        reset: shouldAddOffset
      };
    }
  });
  var flip = function(options) {
    if (options === void 0) {
      options = {};
    }
    return {
      name: "flip",
      options,
      async fn(state2) {
        var _middlewareData$arrow, _middlewareData$flip;
        const {
          placement,
          middlewareData,
          rects,
          initialPlacement,
          platform: platform2,
          elements
        } = state2;
        const {
          mainAxis: checkMainAxis = true,
          crossAxis: checkCrossAxis = true,
          fallbackPlacements: specifiedFallbackPlacements,
          fallbackStrategy = "bestFit",
          fallbackAxisSideDirection = "none",
          flipAlignment = true,
          ...detectOverflowOptions
        } = evaluate(options, state2);
        if ((_middlewareData$arrow = middlewareData.arrow) != null && _middlewareData$arrow.alignmentOffset) {
          return {};
        }
        const side = getSide(placement);
        const initialSideAxis = getSideAxis(initialPlacement);
        const isBasePlacement = getSide(initialPlacement) === initialPlacement;
        const rtl = await (platform2.isRTL == null ? void 0 : platform2.isRTL(elements.floating));
        const fallbackPlacements = specifiedFallbackPlacements || (isBasePlacement || !flipAlignment ? [getOppositePlacement(initialPlacement)] : getExpandedPlacements(initialPlacement));
        const hasFallbackAxisSideDirection = fallbackAxisSideDirection !== "none";
        if (!specifiedFallbackPlacements && hasFallbackAxisSideDirection) {
          fallbackPlacements.push(...getOppositeAxisPlacements(initialPlacement, flipAlignment, fallbackAxisSideDirection, rtl));
        }
        const placements2 = [initialPlacement, ...fallbackPlacements];
        const overflow = await platform2.detectOverflow(state2, detectOverflowOptions);
        const overflows = [];
        let overflowsData = ((_middlewareData$flip = middlewareData.flip) == null ? void 0 : _middlewareData$flip.overflows) || [];
        if (checkMainAxis) {
          overflows.push(overflow[side]);
        }
        if (checkCrossAxis) {
          const sides2 = getAlignmentSides(placement, rects, rtl);
          overflows.push(overflow[sides2[0]], overflow[sides2[1]]);
        }
        overflowsData = [...overflowsData, {
          placement,
          overflows
        }];
        if (!overflows.every((side2) => side2 <= 0)) {
          var _middlewareData$flip2, _overflowsData$filter;
          const nextIndex2 = (((_middlewareData$flip2 = middlewareData.flip) == null ? void 0 : _middlewareData$flip2.index) || 0) + 1;
          const nextPlacement = placements2[nextIndex2];
          if (nextPlacement) {
            const ignoreCrossAxisOverflow = checkCrossAxis === "alignment" ? initialSideAxis !== getSideAxis(nextPlacement) : false;
            if (!ignoreCrossAxisOverflow || // We leave the current main axis only if every placement on that axis
            // overflows the main axis.
            overflowsData.every((d) => getSideAxis(d.placement) === initialSideAxis ? d.overflows[0] > 0 : true)) {
              return {
                data: {
                  index: nextIndex2,
                  overflows: overflowsData
                },
                reset: {
                  placement: nextPlacement
                }
              };
            }
          }
          let resetPlacement = (_overflowsData$filter = overflowsData.filter((d) => d.overflows[0] <= 0).sort((a, b) => a.overflows[1] - b.overflows[1])[0]) == null ? void 0 : _overflowsData$filter.placement;
          if (!resetPlacement) {
            if (fallbackStrategy === "bestFit") {
              var _overflowsData$filter2;
              resetPlacement = (_overflowsData$filter2 = overflowsData.filter((d) => {
                const currentSideAxis = getSideAxis(d.placement);
                return !hasFallbackAxisSideDirection || currentSideAxis === initialSideAxis || // Create a bias to the `y` side axis due to horizontal
                // reading directions favoring greater width.
                currentSideAxis === "y";
              }).map((d) => [d.placement, d.overflows.reduce((acc, overflow2) => acc + (overflow2 > 0 ? overflow2 : 0), 0)]).sort((a, b) => a[1] - b[1])[0]) == null ? void 0 : _overflowsData$filter2[0];
            } else if (fallbackStrategy === "initialPlacement") {
              resetPlacement = initialPlacement;
            }
          }
          if (placement !== resetPlacement) {
            return {
              reset: {
                placement: resetPlacement
              }
            };
          }
        }
        return {};
      }
    };
  };
  function getSideOffsets(overflow, rect) {
    return {
      top: overflow.top - rect.height,
      right: overflow.right - rect.width,
      bottom: overflow.bottom - rect.height,
      left: overflow.left - rect.width
    };
  }
  function isAnySideFullyClipped(overflow) {
    return sides.some((side) => overflow[side] >= 0);
  }
  var hide = function(options) {
    if (options === void 0) {
      options = {};
    }
    return {
      name: "hide",
      options,
      async fn(state2) {
        const {
          rects,
          platform: platform2
        } = state2;
        const {
          strategy = "referenceHidden",
          ...detectOverflowOptions
        } = evaluate(options, state2);
        const escaped = strategy === "escaped";
        const overflow = await platform2.detectOverflow(state2, {
          ...detectOverflowOptions,
          ...escaped ? {
            altBoundary: true
          } : {
            elementContext: "reference"
          }
        });
        const offsets = getSideOffsets(overflow, escaped ? rects.floating : rects.reference);
        return {
          data: {
            [strategy + "Offsets"]: offsets,
            [strategy]: isAnySideFullyClipped(offsets)
          }
        };
      }
    };
  };
  var originSides = /* @__PURE__ */ new Set(["left", "top"]);
  async function convertValueToCoords(state2, options) {
    const {
      placement,
      platform: platform2,
      elements
    } = state2;
    const rtl = await (platform2.isRTL == null ? void 0 : platform2.isRTL(elements.floating));
    const side = getSide(placement);
    const alignment = getAlignment(placement);
    const isVertical = getSideAxis(placement) === "y";
    const mainAxisMulti = originSides.has(side) ? -1 : 1;
    const crossAxisMulti = rtl && isVertical ? -1 : 1;
    const rawValue = evaluate(options, state2);
    let mainAxis;
    let crossAxis = 0;
    let alignmentAxis;
    if (typeof rawValue === "number") {
      mainAxis = rawValue;
    } else {
      mainAxis = rawValue.mainAxis || 0;
      crossAxis = rawValue.crossAxis || 0;
      alignmentAxis = rawValue.alignmentAxis;
    }
    if (alignment && typeof alignmentAxis === "number") {
      crossAxis = alignment === "end" ? alignmentAxis * -1 : alignmentAxis;
    }
    return isVertical ? {
      x: crossAxis * crossAxisMulti,
      y: mainAxis * mainAxisMulti
    } : {
      x: mainAxis * mainAxisMulti,
      y: crossAxis * crossAxisMulti
    };
  }
  var offset = function(options) {
    if (options === void 0) {
      options = 0;
    }
    return {
      name: "offset",
      options,
      async fn(state2) {
        var _middlewareData$offse, _middlewareData$arrow;
        const {
          x,
          y,
          placement,
          middlewareData
        } = state2;
        const diffCoords = await convertValueToCoords(state2, options);
        if (placement === ((_middlewareData$offse = middlewareData.offset) == null ? void 0 : _middlewareData$offse.placement) && (_middlewareData$arrow = middlewareData.arrow) != null && _middlewareData$arrow.alignmentOffset) {
          return {};
        }
        return {
          x: x + diffCoords.x,
          y: y + diffCoords.y,
          data: {
            ...diffCoords,
            placement
          }
        };
      }
    };
  };
  var shift = function(options) {
    if (options === void 0) {
      options = {};
    }
    return {
      name: "shift",
      options,
      async fn(state2) {
        const {
          x,
          y,
          placement,
          platform: platform2
        } = state2;
        const {
          mainAxis: checkMainAxis = true,
          crossAxis: checkCrossAxis = false,
          limiter = {
            fn: (_ref) => {
              let {
                x: x2,
                y: y2
              } = _ref;
              return {
                x: x2,
                y: y2
              };
            }
          },
          ...detectOverflowOptions
        } = evaluate(options, state2);
        const overflow = await platform2.detectOverflow(state2, detectOverflowOptions);
        const crossAxis = getSideAxis(placement);
        const mainAxis = getOppositeAxis(crossAxis);
        let mainAxisCoord = state2[mainAxis];
        let crossAxisCoord = state2[crossAxis];
        const clampCoord = (axis, coord) => clamp(coord + overflow[axis === "y" ? "top" : "left"], coord, coord - overflow[axis === "y" ? "bottom" : "right"]);
        if (checkMainAxis) {
          mainAxisCoord = clampCoord(mainAxis, mainAxisCoord);
        }
        if (checkCrossAxis) {
          crossAxisCoord = clampCoord(crossAxis, crossAxisCoord);
        }
        const limitedCoords = limiter.fn({
          ...state2,
          [mainAxis]: mainAxisCoord,
          [crossAxis]: crossAxisCoord
        });
        return {
          ...limitedCoords,
          data: {
            x: limitedCoords.x - x,
            y: limitedCoords.y - y,
            enabled: {
              [mainAxis]: checkMainAxis,
              [crossAxis]: checkCrossAxis
            }
          }
        };
      }
    };
  };
  var limitShift = function(options) {
    if (options === void 0) {
      options = {};
    }
    return {
      options,
      fn(state2) {
        const {
          placement,
          rects,
          middlewareData
        } = state2;
        const {
          offset: offset3 = 0,
          mainAxis: checkMainAxis = true,
          crossAxis: checkCrossAxis = true
        } = evaluate(options, state2);
        const crossAxis = getSideAxis(placement);
        const mainAxis = getOppositeAxis(crossAxis);
        let mainAxisCoord = state2[mainAxis];
        let crossAxisCoord = state2[crossAxis];
        const rawOffset = evaluate(offset3, state2);
        const {
          mainAxis: mainAxisOffset = 0,
          crossAxis: crossAxisOffset = 0
        } = typeof rawOffset === "number" ? {
          mainAxis: rawOffset
        } : rawOffset;
        if (checkMainAxis) {
          const len = mainAxis === "y" ? "height" : "width";
          const limitMin = rects.reference[mainAxis] - rects.floating[len] + mainAxisOffset;
          const limitMax = rects.reference[mainAxis] + rects.reference[len] - mainAxisOffset;
          if (mainAxisCoord < limitMin) {
            mainAxisCoord = limitMin;
          } else if (mainAxisCoord > limitMax) {
            mainAxisCoord = limitMax;
          }
        }
        if (checkCrossAxis) {
          var _middlewareData$offse;
          const len = mainAxis === "y" ? "width" : "height";
          const isOriginSide = originSides.has(getSide(placement));
          const offsetData = ((_middlewareData$offse = middlewareData.offset) == null ? void 0 : _middlewareData$offse[crossAxis]) || 0;
          const limitMin = rects.reference[crossAxis] - rects.floating[len] + (isOriginSide ? offsetData : crossAxisOffset);
          const limitMax = rects.reference[crossAxis] + rects.reference[len] + (isOriginSide ? -crossAxisOffset : offsetData);
          if (crossAxisCoord < limitMin) {
            crossAxisCoord = limitMin;
          } else if (crossAxisCoord > limitMax) {
            crossAxisCoord = limitMax;
          }
        }
        return {
          [mainAxis]: mainAxisCoord,
          [crossAxis]: crossAxisCoord
        };
      }
    };
  };
  var size = function(options) {
    if (options === void 0) {
      options = {};
    }
    return {
      name: "size",
      options,
      async fn(state2) {
        const {
          placement,
          rects,
          platform: platform2,
          elements
        } = state2;
        const {
          apply = () => {
          },
          ...detectOverflowOptions
        } = evaluate(options, state2);
        const overflow = await platform2.detectOverflow(state2, detectOverflowOptions);
        const side = getSide(placement);
        const alignment = getAlignment(placement);
        const isYAxis = getSideAxis(placement) === "y";
        const {
          width,
          height
        } = rects.floating;
        let heightSide;
        let widthSide;
        if (isYAxis) {
          heightSide = side;
          widthSide = alignment === (await (platform2.isRTL == null ? void 0 : platform2.isRTL(elements.floating)) ? "start" : "end") ? "left" : "right";
        } else {
          widthSide = side;
          heightSide = alignment === "end" ? "top" : "bottom";
        }
        const maximumClippingHeight = height - overflow.top - overflow.bottom;
        const maximumClippingWidth = width - overflow.left - overflow.right;
        const overflowAvailableHeight = min2(height - overflow[heightSide], maximumClippingHeight);
        const overflowAvailableWidth = min2(width - overflow[widthSide], maximumClippingWidth);
        const shiftData = state2.middlewareData.shift;
        const noShift = !shiftData;
        let availableHeight = overflowAvailableHeight;
        let availableWidth = overflowAvailableWidth;
        if (shiftData != null && shiftData.enabled.x) {
          availableWidth = maximumClippingWidth;
        }
        if (shiftData != null && shiftData.enabled.y) {
          availableHeight = maximumClippingHeight;
        }
        if (noShift && !alignment) {
          if (isYAxis) {
            availableWidth = width - 2 * max2(overflow.left, overflow.right);
          } else {
            availableHeight = height - 2 * max2(overflow.top, overflow.bottom);
          }
        }
        await apply({
          ...state2,
          availableWidth,
          availableHeight
        });
        const nextDimensions = await platform2.getDimensions(elements.floating);
        if (width !== nextDimensions.width || height !== nextDimensions.height) {
          return {
            reset: {
              rects: true
            }
          };
        }
        return {};
      }
    };
  };

  // node_modules/@floating-ui/utils/dist/floating-ui.utils.dom.mjs
  function hasWindow() {
    return typeof window !== "undefined";
  }
  function getNodeName2(node) {
    if (isNode2(node)) {
      return (node.nodeName || "").toLowerCase();
    }
    return "#document";
  }
  function getWindow2(node) {
    var _node$ownerDocument;
    return (node == null || (_node$ownerDocument = node.ownerDocument) == null ? void 0 : _node$ownerDocument.defaultView) || window;
  }
  function getDocumentElement2(node) {
    var _ref;
    return (_ref = (isNode2(node) ? node.ownerDocument : node.document) || window.document) == null ? void 0 : _ref.documentElement;
  }
  function isNode2(value) {
    if (!hasWindow()) {
      return false;
    }
    return value instanceof Node || value instanceof getWindow2(value).Node;
  }
  function isElement2(value) {
    if (!hasWindow()) {
      return false;
    }
    return value instanceof Element || value instanceof getWindow2(value).Element;
  }
  function isHTMLElement2(value) {
    if (!hasWindow()) {
      return false;
    }
    return value instanceof HTMLElement || value instanceof getWindow2(value).HTMLElement;
  }
  function isShadowRoot2(value) {
    if (!hasWindow() || typeof ShadowRoot === "undefined") {
      return false;
    }
    return value instanceof ShadowRoot || value instanceof getWindow2(value).ShadowRoot;
  }
  function isOverflowElement2(element) {
    const {
      overflow,
      overflowX,
      overflowY,
      display
    } = getComputedStyle2(element);
    return /auto|scroll|overlay|hidden|clip/.test(overflow + overflowY + overflowX) && display !== "inline" && display !== "contents";
  }
  function isTableElement(element) {
    return /^(table|td|th)$/.test(getNodeName2(element));
  }
  var topLayerSelectors = [":popover-open", ":modal"];
  function isTopLayer(element) {
    if (typeof element.matches !== "function") {
      return false;
    }
    for (let i = 0; i < topLayerSelectors.length; ) {
      try {
        if (element.matches(topLayerSelectors[i])) {
          return true;
        }
        i++;
      } catch (_e) {
        topLayerSelectors.splice(i, 1);
      }
    }
    return false;
  }
  var willChangeRe = /transform|translate|scale|rotate|perspective|filter/;
  var containRe = /paint|layout|strict|content/;
  var isNotNone = (value) => !!value && value !== "none";
  var isWebKitValue;
  function isContainingBlock(elementOrCss) {
    const css = isElement2(elementOrCss) ? getComputedStyle2(elementOrCss) : elementOrCss;
    return isNotNone(css.transform) || isNotNone(css.translate) || isNotNone(css.scale) || isNotNone(css.rotate) || isNotNone(css.perspective) || !isWebKit2() && (isNotNone(css.backdropFilter) || isNotNone(css.filter)) || willChangeRe.test(css.willChange || "") || containRe.test(css.contain || "");
  }
  function getContainingBlock(element) {
    let currentNode = getParentNode3(element);
    while (isHTMLElement2(currentNode) && !isLastTraversableNode(currentNode)) {
      if (isContainingBlock(currentNode)) {
        return currentNode;
      } else if (isTopLayer(currentNode)) {
        return null;
      }
      currentNode = getParentNode3(currentNode);
    }
    return null;
  }
  function isWebKit2() {
    if (isWebKitValue == null) {
      isWebKitValue = typeof CSS !== "undefined" && CSS.supports && CSS.supports("-webkit-backdrop-filter", "none");
    }
    return isWebKitValue;
  }
  function isLastTraversableNode(node) {
    return /^(html|body|#document)$/.test(getNodeName2(node));
  }
  function getComputedStyle2(element) {
    return getWindow2(element).getComputedStyle(element);
  }
  function getNodeScroll(element) {
    if (isElement2(element)) {
      return {
        scrollLeft: element.scrollLeft,
        scrollTop: element.scrollTop
      };
    }
    return {
      scrollLeft: element.scrollX,
      scrollTop: element.scrollY
    };
  }
  function getParentNode3(node) {
    if (getNodeName2(node) === "html") {
      return node;
    }
    const result = (
      // Step into the shadow DOM of the parent of a slotted node.
      node.assignedSlot || // DOM Element detected.
      node.parentNode || // ShadowRoot detected.
      isShadowRoot2(node) && node.host || // Fallback.
      getDocumentElement2(node)
    );
    return isShadowRoot2(result) ? result.host : result;
  }
  function getNearestOverflowAncestor2(node) {
    const parentNode = getParentNode3(node);
    if (isLastTraversableNode(parentNode)) {
      return (node.ownerDocument || node).body || getDocumentElement2(node);
    }
    if (isHTMLElement2(parentNode) && isOverflowElement2(parentNode)) {
      return parentNode;
    }
    return getNearestOverflowAncestor2(parentNode);
  }
  function getOverflowAncestors2(node, list, traverseIframes) {
    var _node$ownerDocument2;
    if (list === void 0) {
      list = [];
    }
    if (traverseIframes === void 0) {
      traverseIframes = true;
    }
    const scrollableAncestor = getNearestOverflowAncestor2(node);
    const isBody = scrollableAncestor === ((_node$ownerDocument2 = node.ownerDocument) == null ? void 0 : _node$ownerDocument2.body) || scrollableAncestor === getDocumentElement2(node);
    const win = getWindow2(scrollableAncestor);
    if (isBody) {
      const frameElement = getFrameElement(win);
      return list.concat(
        win,
        win.visualViewport || [],
        // A template content document has neither a body nor a document element.
        scrollableAncestor && isOverflowElement2(scrollableAncestor) ? scrollableAncestor : [],
        frameElement && traverseIframes ? getOverflowAncestors2(frameElement) : []
      );
    } else {
      return list.concat(scrollableAncestor, getOverflowAncestors2(scrollableAncestor, [], traverseIframes));
    }
  }
  function getFrameElement(win) {
    return win.parent && Object.getPrototypeOf(win.parent) ? win.frameElement : null;
  }

  // node_modules/@floating-ui/dom/dist/floating-ui.dom.mjs
  function getCssDimensions(element) {
    const css = getComputedStyle2(element);
    let width = parseFloat(css.width) || 0;
    let height = parseFloat(css.height) || 0;
    const hasOffset = isHTMLElement2(element);
    const offsetWidth = hasOffset ? element.offsetWidth : width;
    const offsetHeight = hasOffset ? element.offsetHeight : height;
    const shouldFallback = round2(width) !== offsetWidth || round2(height) !== offsetHeight;
    if (shouldFallback) {
      width = offsetWidth;
      height = offsetHeight;
    }
    return {
      width,
      height,
      $: shouldFallback
    };
  }
  function unwrapElement(element) {
    return !isElement2(element) ? element.contextElement : element;
  }
  function getScale(element) {
    const domElement = unwrapElement(element);
    if (!isHTMLElement2(domElement)) {
      return createCoords(1);
    }
    const rect = domElement.getBoundingClientRect();
    const {
      width,
      height,
      $
    } = getCssDimensions(domElement);
    const x = ($ ? round2(rect.width) : rect.width) / width;
    const y = ($ ? round2(rect.height) : rect.height) / height;
    return {
      x: x && Number.isFinite(x) ? x : 1,
      y: y && Number.isFinite(y) ? y : 1
    };
  }
  var noOffsets = /* @__PURE__ */ createCoords(0);
  function getVisualOffsets(element) {
    const win = getWindow2(element);
    if (!isWebKit2() || !win.visualViewport) {
      return noOffsets;
    }
    return {
      x: win.visualViewport.offsetLeft,
      y: win.visualViewport.offsetTop
    };
  }
  function shouldAddVisualOffsets(element, isFixed, floatingOffsetParent) {
    if (isFixed === void 0) {
      isFixed = false;
    }
    return !!floatingOffsetParent && isFixed && floatingOffsetParent === getWindow2(element);
  }
  function getBoundingClientRect(element, includeScale, isFixedStrategy, offsetParent) {
    if (includeScale === void 0) {
      includeScale = false;
    }
    if (isFixedStrategy === void 0) {
      isFixedStrategy = false;
    }
    const clientRect = element.getBoundingClientRect();
    const domElement = unwrapElement(element);
    const scale = includeScale && (!offsetParent || isElement2(offsetParent)) ? getScale(offsetParent || element) : createCoords(1);
    const visualOffsets = shouldAddVisualOffsets(domElement, isFixedStrategy, offsetParent) ? getVisualOffsets(domElement) : createCoords(0);
    let x = (clientRect.left + visualOffsets.x) / scale.x;
    let y = (clientRect.top + visualOffsets.y) / scale.y;
    let width = clientRect.width / scale.x;
    let height = clientRect.height / scale.y;
    if (domElement && offsetParent) {
      const win = getWindow2(domElement);
      const offsetWin = isElement2(offsetParent) ? getWindow2(offsetParent) : offsetParent;
      let currentWin = win;
      let currentIFrame = getFrameElement(currentWin);
      while (currentIFrame && offsetWin !== currentWin) {
        const iframeScale = getScale(currentIFrame);
        const iframeRect = currentIFrame.getBoundingClientRect();
        const css = getComputedStyle2(currentIFrame);
        const left = iframeRect.left + (currentIFrame.clientLeft + parseFloat(css.paddingLeft)) * iframeScale.x;
        const top = iframeRect.top + (currentIFrame.clientTop + parseFloat(css.paddingTop)) * iframeScale.y;
        x *= iframeScale.x;
        y *= iframeScale.y;
        width *= iframeScale.x;
        height *= iframeScale.y;
        x += left;
        y += top;
        currentWin = getWindow2(currentIFrame);
        currentIFrame = getFrameElement(currentWin);
      }
    }
    return rectToClientRect({
      width,
      height,
      x,
      y
    });
  }
  function getCurrentCSSZoom(element) {
    return element.currentCSSZoom || 1;
  }
  function getWindowScrollBarX(html, rect) {
    if (rect === void 0) {
      rect = html.getBoundingClientRect();
    }
    return rect.left + html.scrollLeft;
  }
  function getHTMLOffset(documentElement, scroll) {
    const htmlRect = documentElement.getBoundingClientRect();
    const x = htmlRect.left + scroll.scrollLeft - getWindowScrollBarX(documentElement, htmlRect);
    const y = htmlRect.top + scroll.scrollTop;
    return {
      x,
      y
    };
  }
  function convertOffsetParentRelativeRectToViewportRelativeRect(_ref) {
    let {
      elements,
      rect,
      offsetParent,
      strategy
    } = _ref;
    const isFixed = strategy === "fixed";
    const documentElement = getDocumentElement2(offsetParent);
    if (offsetParent === documentElement) {
      return rect;
    }
    let scroll = {
      scrollLeft: 0,
      scrollTop: 0
    };
    let scale = createCoords(1);
    let offsetX = 0;
    let offsetY = 0;
    const isOffsetParentAnHTMLElement = isHTMLElement2(offsetParent);
    if (isOffsetParentAnHTMLElement || !isFixed) {
      if (getNodeName2(offsetParent) !== "body" || isOverflowElement2(documentElement)) {
        scroll = getNodeScroll(offsetParent);
      }
      if (isOffsetParentAnHTMLElement) {
        const offsetRect = getBoundingClientRect(offsetParent);
        scale = getScale(offsetParent);
        offsetX = offsetRect.x + offsetParent.clientLeft * scale.x;
        offsetY = offsetRect.y + offsetParent.clientTop * scale.y;
      }
    }
    const htmlOffset = !isOffsetParentAnHTMLElement && !isFixed ? getHTMLOffset(documentElement, scroll) : createCoords(0);
    if (!isElement2(offsetParent) && elements) {
      scale = createCoords(getCurrentCSSZoom(elements.floating));
    }
    return {
      width: rect.width * scale.x,
      height: rect.height * scale.y,
      x: rect.x * scale.x - scroll.scrollLeft * (isOffsetParentAnHTMLElement ? scale.x : 1) + offsetX + htmlOffset.x,
      y: rect.y * scale.y - scroll.scrollTop * (isOffsetParentAnHTMLElement ? scale.y : 1) + offsetY + htmlOffset.y
    };
  }
  function getClientRects(element) {
    return element.getClientRects ? Array.from(element.getClientRects()) : [];
  }
  function getDocumentRect(html) {
    const scroll = getNodeScroll(html);
    const body = html.ownerDocument.body || html;
    const width = max2(html.scrollWidth, html.clientWidth, body.scrollWidth, body.clientWidth);
    const height = max2(html.scrollHeight, html.clientHeight, body.scrollHeight, body.clientHeight);
    let x = -scroll.scrollLeft + getWindowScrollBarX(html);
    const y = -scroll.scrollTop;
    if (getComputedStyle2(body).direction === "rtl") {
      x += max2(html.clientWidth, body.clientWidth) - width;
    }
    return {
      width,
      height,
      x,
      y
    };
  }
  var SCROLLBAR_MAX = 25;
  function getViewportRect(element, strategy, rootBoundary) {
    if (rootBoundary === void 0) {
      rootBoundary = "viewport";
    }
    const isLayoutViewport = rootBoundary === "layoutViewport";
    const win = getWindow2(element);
    const html = getDocumentElement2(element);
    const visualViewport = win.visualViewport;
    let width = html.clientWidth;
    let height = html.clientHeight;
    let x = 0;
    let y = 0;
    if (visualViewport) {
      const layoutRelativeClientCoords = !isWebKit2() || strategy === "fixed";
      if (isLayoutViewport) {
        if (!layoutRelativeClientCoords) {
          x = -visualViewport.offsetLeft;
          y = -visualViewport.offsetTop;
        }
      } else {
        width = visualViewport.width;
        height = visualViewport.height;
        if (layoutRelativeClientCoords) {
          x = visualViewport.offsetLeft;
          y = visualViewport.offsetTop;
        }
      }
    }
    const htmlRect = html.getBoundingClientRect();
    const windowScrollbarX = getWindowScrollBarX(html, htmlRect);
    const reservedWidth = win.document.compatMode === "BackCompat" ? width - html.clientWidth : html.clientWidth - html.offsetWidth * getCurrentCSSZoom(html);
    if (windowScrollbarX <= 0 && reservedWidth > 0 && reservedWidth / getCurrentCSSZoom(html.ownerDocument.body || html) <= SCROLLBAR_MAX) {
      const scrollbarGutter = getComputedStyle2(html).scrollbarGutter;
      if (scrollbarGutter && scrollbarGutter !== "auto") {
        width -= reservedWidth;
      }
    }
    return {
      width,
      height,
      x,
      y
    };
  }
  function getInnerBoundingClientRect(element, strategy) {
    const clientRect = getBoundingClientRect(element, true, strategy === "fixed");
    const top = clientRect.top + element.clientTop;
    const left = clientRect.left + element.clientLeft;
    const scale = getScale(element);
    const width = element.clientWidth * scale.x;
    const height = element.clientHeight * scale.y;
    const x = left * scale.x;
    const y = top * scale.y;
    return {
      width,
      height,
      x,
      y
    };
  }
  function getClientRectFromClippingAncestor(element, clippingAncestor, strategy) {
    let rect;
    if (clippingAncestor === "viewport" || clippingAncestor === "layoutViewport") {
      rect = getViewportRect(element, strategy, clippingAncestor);
    } else if (clippingAncestor === "document") {
      rect = getDocumentRect(getDocumentElement2(element));
    } else if (isElement2(clippingAncestor)) {
      rect = getInnerBoundingClientRect(clippingAncestor, strategy);
    } else {
      const visualOffsets = getVisualOffsets(element);
      rect = {
        x: clippingAncestor.x - visualOffsets.x,
        y: clippingAncestor.y - visualOffsets.y,
        width: clippingAncestor.width,
        height: clippingAncestor.height
      };
    }
    return rectToClientRect(rect);
  }
  function getClippingElementAncestors(element, cache) {
    const cachedResult = cache.get(element);
    if (cachedResult) {
      return cachedResult;
    }
    let result = getOverflowAncestors2(element, [], false).filter((el) => isElement2(el) && !isLastTraversableNode(el));
    let lastKeptComputedStyle = null;
    const elementIsFixed = getComputedStyle2(element).position === "fixed";
    let currentNode = elementIsFixed ? getParentNode3(element) : element;
    while (isElement2(currentNode) && !isLastTraversableNode(currentNode)) {
      const computedStyle = getComputedStyle2(currentNode);
      const currentNodeIsContaining = isContainingBlock(currentNode);
      const lastPosition = lastKeptComputedStyle ? lastKeptComputedStyle.position : elementIsFixed ? "fixed" : "";
      const shouldDropCurrentNode = !currentNodeIsContaining && (lastPosition === "fixed" || lastPosition === "absolute" && computedStyle.position === "static");
      if (shouldDropCurrentNode) {
        result = result.filter((ancestor) => ancestor !== currentNode);
      } else {
        lastKeptComputedStyle = computedStyle;
      }
      if (isTopLayer(currentNode)) {
        const externalAncestors = getOverflowAncestors2(currentNode, [], false);
        result = result.filter((ancestor) => !externalAncestors.includes(ancestor));
        break;
      }
      currentNode = getParentNode3(currentNode);
    }
    cache.set(element, result);
    return result;
  }
  function getClippingRect(_ref) {
    let {
      element,
      boundary,
      rootBoundary,
      strategy
    } = _ref;
    const elementClippingAncestors = boundary === "clippingAncestors" ? isTopLayer(element) ? [] : getClippingElementAncestors(element, this._c) : [].concat(boundary);
    const clippingAncestors = [...elementClippingAncestors, rootBoundary];
    const firstRect = getClientRectFromClippingAncestor(element, clippingAncestors[0], strategy);
    let top = firstRect.top;
    let right = firstRect.right;
    let bottom = firstRect.bottom;
    let left = firstRect.left;
    for (let i = 1; i < clippingAncestors.length; i++) {
      const rect = getClientRectFromClippingAncestor(element, clippingAncestors[i], strategy);
      top = max2(rect.top, top);
      right = min2(rect.right, right);
      bottom = min2(rect.bottom, bottom);
      left = max2(rect.left, left);
    }
    return {
      width: right - left,
      height: bottom - top,
      x: left,
      y: top
    };
  }
  function getDimensions(element) {
    const {
      width,
      height
    } = getCssDimensions(element);
    return {
      width,
      height
    };
  }
  function getRectRelativeToOffsetParent(element, offsetParent, strategy, floating) {
    const isOffsetParentAnHTMLElement = isHTMLElement2(offsetParent);
    const documentElement = getDocumentElement2(offsetParent);
    const isFixed = strategy === "fixed";
    const rect = getBoundingClientRect(element, true, isFixed, offsetParent);
    let scroll = {
      scrollLeft: 0,
      scrollTop: 0
    };
    let offsetX = 0;
    let offsetY = 0;
    if (isOffsetParentAnHTMLElement || !isFixed) {
      if (getNodeName2(offsetParent) !== "body" || isOverflowElement2(documentElement)) {
        scroll = getNodeScroll(offsetParent);
      }
      if (isOffsetParentAnHTMLElement) {
        const offsetRect = getBoundingClientRect(offsetParent, true, isFixed, offsetParent);
        offsetX = offsetRect.x + offsetParent.clientLeft;
        offsetY = offsetRect.y + offsetParent.clientTop;
      }
    }
    if (!isOffsetParentAnHTMLElement) {
      offsetX = getWindowScrollBarX(documentElement);
    }
    const htmlOffset = !isOffsetParentAnHTMLElement && !isFixed ? getHTMLOffset(documentElement, scroll) : createCoords(0);
    const zoom = isElement2(offsetParent) ? 1 : getCurrentCSSZoom(floating);
    return {
      x: (rect.left + scroll.scrollLeft - offsetX - htmlOffset.x) / zoom,
      y: (rect.top + scroll.scrollTop - offsetY - htmlOffset.y) / zoom,
      width: rect.width / zoom,
      height: rect.height / zoom
    };
  }
  function isStaticPositioned(element) {
    return getComputedStyle2(element).position === "static";
  }
  function getTrueOffsetParent(element, polyfill) {
    if (!isHTMLElement2(element) || getComputedStyle2(element).position === "fixed") {
      return null;
    }
    if (polyfill) {
      return polyfill(element);
    }
    let rawOffsetParent = element.offsetParent;
    if (getDocumentElement2(element) === rawOffsetParent) {
      rawOffsetParent = rawOffsetParent.ownerDocument.body;
    }
    return rawOffsetParent;
  }
  function getOffsetParent(element, polyfill) {
    const win = getWindow2(element);
    if (isTopLayer(element)) {
      return win;
    }
    if (!isHTMLElement2(element)) {
      let svgOffsetParent = getParentNode3(element);
      while (svgOffsetParent && !isLastTraversableNode(svgOffsetParent)) {
        if (isElement2(svgOffsetParent) && !isStaticPositioned(svgOffsetParent)) {
          return svgOffsetParent;
        }
        svgOffsetParent = getParentNode3(svgOffsetParent);
      }
      return win;
    }
    let offsetParent = getTrueOffsetParent(element, polyfill);
    while (offsetParent && isTableElement(offsetParent) && isStaticPositioned(offsetParent)) {
      offsetParent = getTrueOffsetParent(offsetParent, polyfill);
    }
    if (offsetParent && isLastTraversableNode(offsetParent) && isStaticPositioned(offsetParent) && !isContainingBlock(offsetParent)) {
      return win;
    }
    return offsetParent || getContainingBlock(element) || win;
  }
  var getElementRects = async function(data) {
    const getOffsetParentFn = this.getOffsetParent || getOffsetParent;
    const getDimensionsFn = this.getDimensions;
    const floatingDimensions = await getDimensionsFn(data.floating);
    return {
      reference: getRectRelativeToOffsetParent(data.reference, await getOffsetParentFn(data.floating), data.strategy, data.floating),
      floating: {
        x: 0,
        y: 0,
        width: floatingDimensions.width,
        height: floatingDimensions.height
      }
    };
  };
  function isRTL(element) {
    return getComputedStyle2(element).direction === "rtl";
  }
  var platform = {
    convertOffsetParentRelativeRectToViewportRelativeRect,
    getDocumentElement: getDocumentElement2,
    getClippingRect,
    getOffsetParent,
    getElementRects,
    getClientRects,
    getDimensions,
    getScale,
    isElement: isElement2,
    isRTL
  };
  function rectsAreEqual(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  }
  function observeMove(element, onMove, ancestorResize) {
    let io = null;
    let timeoutId;
    const root = getDocumentElement2(element);
    function cleanup() {
      var _io;
      clearTimeout(timeoutId);
      (_io = io) == null || _io.disconnect();
      io = null;
    }
    function refresh(skip, threshold) {
      if (skip === void 0) {
        skip = false;
      }
      if (threshold === void 0) {
        threshold = 1;
      }
      cleanup();
      const elementRectForRootMargin = element.getBoundingClientRect();
      const {
        left,
        top,
        width,
        height
      } = elementRectForRootMargin;
      if (!skip) {
        onMove();
      }
      if (!width || !height) {
        return;
      }
      const insetTop = floor2(top);
      const insetRight = floor2(root.clientWidth - (left + width));
      const insetBottom = floor2(root.clientHeight - (top + height));
      const insetLeft = floor2(left);
      const rootMargin = -insetTop + "px " + -insetRight + "px " + -insetBottom + "px " + -insetLeft + "px";
      const options = {
        rootMargin,
        threshold: clamp(0, threshold, 1) || 1
      };
      let isFirstUpdate = true;
      function handleObserve(entries) {
        const ratio = entries[0].intersectionRatio;
        if (!rectsAreEqual(elementRectForRootMargin, element.getBoundingClientRect())) {
          return refresh();
        }
        if (ratio !== threshold) {
          if (!isFirstUpdate) {
            return refresh();
          }
          if (!ratio) {
            timeoutId = setTimeout(() => {
              refresh(false, 1e-7);
            }, 1e3);
          } else {
            refresh(false, ratio);
          }
        }
        isFirstUpdate = false;
      }
      try {
        io = new IntersectionObserver(handleObserve, {
          ...options,
          // Handle <iframe>s
          root: root.ownerDocument
        });
      } catch (_e) {
        io = new IntersectionObserver(handleObserve, options);
      }
      io.observe(element);
    }
    const win = getWindow2(element);
    const handleResize = () => refresh(ancestorResize);
    win.addEventListener("resize", handleResize);
    refresh(true);
    return () => {
      win.removeEventListener("resize", handleResize);
      cleanup();
    };
  }
  function autoUpdate(reference, floating, update, options) {
    if (options === void 0) {
      options = {};
    }
    const {
      ancestorScroll = true,
      ancestorResize = true,
      elementResize = typeof ResizeObserver === "function",
      layoutShift = typeof IntersectionObserver === "function",
      animationFrame = false
    } = options;
    const referenceEl = unwrapElement(reference);
    const ancestors = ancestorScroll || ancestorResize ? [...referenceEl ? getOverflowAncestors2(referenceEl) : [], ...floating ? getOverflowAncestors2(floating) : []] : [];
    ancestors.forEach((ancestor) => {
      ancestorScroll && ancestor.addEventListener("scroll", update);
      ancestorResize && ancestor.addEventListener("resize", update);
    });
    const cleanupIo = referenceEl && layoutShift ? observeMove(referenceEl, update, ancestorResize) : null;
    let reobserveFrame = -1;
    let resizeObserver = null;
    let floatingWidth = -1;
    let floatingHeight = -1;
    let reobserveAfterReferenceResize = false;
    if (elementResize) {
      resizeObserver = new ResizeObserver((entries) => {
        let changed = false;
        let referenceResized = false;
        entries.forEach((_ref) => {
          let {
            target,
            contentRect
          } = _ref;
          if (target !== floating) {
            changed = true;
            referenceResized = true;
            return;
          }
          if (reobserveAfterReferenceResize) {
            reobserveAfterReferenceResize = false;
            changed = true;
          }
          const {
            width,
            height
          } = contentRect;
          if (width !== floatingWidth || height !== floatingHeight) {
            changed = true;
          }
          floatingWidth = width;
          floatingHeight = height;
        });
        if (!changed) {
          return;
        }
        if (resizeObserver && floating) {
          resizeObserver.unobserve(floating);
          cancelAnimationFrame(reobserveFrame);
          reobserveFrame = requestAnimationFrame(() => {
            var _resizeObserver;
            (_resizeObserver = resizeObserver) == null || _resizeObserver.observe(floating);
          });
          reobserveAfterReferenceResize = referenceResized;
        }
        update();
      });
      if (referenceEl && !animationFrame) {
        resizeObserver.observe(referenceEl);
      }
      if (floating) {
        resizeObserver.observe(floating);
      }
    }
    let frameId;
    let prevRefRect = null;
    let animationFrameStopped = false;
    if (animationFrame) {
      frameLoop();
    }
    function frameLoop() {
      const nextRefRect = getBoundingClientRect(reference);
      if (prevRefRect && !rectsAreEqual(prevRefRect, nextRefRect)) {
        update();
      }
      prevRefRect = nextRefRect;
      if (!animationFrameStopped) {
        frameId = requestAnimationFrame(frameLoop);
      }
    }
    update();
    return () => {
      var _resizeObserver2;
      ancestors.forEach((ancestor) => {
        ancestorScroll && ancestor.removeEventListener("scroll", update);
        ancestorResize && ancestor.removeEventListener("resize", update);
      });
      cleanupIo == null || cleanupIo();
      (_resizeObserver2 = resizeObserver) == null || _resizeObserver2.disconnect();
      resizeObserver = null;
      if (animationFrame) {
        animationFrameStopped = true;
        cancelAnimationFrame(frameId);
      }
    };
  }
  var offset2 = offset;
  var shift2 = shift;
  var flip2 = flip;
  var size2 = size;
  var hide2 = hide;
  var arrow2 = arrow;
  var limitShift2 = limitShift;
  var computePosition2 = (reference, floating, options) => {
    const cache = /* @__PURE__ */ new Map();
    const mergedOptions = options != null ? options : {};
    const platformWithCache = {
      ...platform,
      ...mergedOptions.platform,
      _c: cache
    };
    return computePosition(reference, floating, {
      ...mergedOptions,
      platform: platformWithCache
    });
  };

  // node_modules/@zag-js/popper/dist/get-anchor.mjs
  function createDOMRect(x = 0, y = 0, width = 0, height = 0) {
    if (typeof DOMRect === "function") return new DOMRect(x, y, width, height);
    const rect = {
      x,
      y,
      width,
      height,
      top: y,
      right: x + width,
      bottom: y + height,
      left: x
    };
    return {
      ...rect,
      toJSON: () => rect
    };
  }
  function getDOMRect(anchorRect) {
    if (!anchorRect) return createDOMRect();
    const { x, y, width, height } = anchorRect;
    return createDOMRect(x, y, width, height);
  }
  function getAnchorElement(anchorElement, getAnchorRect) {
    return {
      contextElement: isHTMLElement(anchorElement) ? anchorElement : anchorElement?.contextElement,
      getBoundingClientRect: () => {
        const anchor = anchorElement;
        const anchorRect = getAnchorRect?.(anchor);
        if (anchorRect || !anchor) return getDOMRect(anchorRect);
        return anchor.getBoundingClientRect();
      }
    };
  }

  // node_modules/@zag-js/popper/dist/middleware.mjs
  var toVar = (value) => ({
    variable: value,
    reference: `var(${value})`
  });
  var cssVars = {
    arrowSize: toVar("--arrow-size"),
    arrowSizeHalf: toVar("--arrow-size-half"),
    arrowBg: toVar("--arrow-background"),
    transformOrigin: toVar("--transform-origin"),
    arrowOffset: toVar("--arrow-offset")
  };
  var getSideAxis2 = (side) => side === "top" || side === "bottom" ? "y" : "x";
  function createTransformOriginMiddleware(opts, arrowEl) {
    return {
      name: "transformOrigin",
      fn(state2) {
        const { elements, middlewareData, placement, rects, y } = state2;
        const side = placement.split("-")[0];
        const axis = getSideAxis2(side);
        const arrowX = middlewareData.arrow?.x || 0;
        const arrowY = middlewareData.arrow?.y || 0;
        const arrowWidth = arrowEl?.clientWidth || 0;
        const arrowHeight = arrowEl?.clientHeight || 0;
        const transformX = arrowX + arrowWidth / 2;
        const transformY = arrowY + arrowHeight / 2;
        const shiftY = Math.abs(middlewareData.shift?.y || 0);
        const halfAnchorHeight = rects.reference.height / 2;
        const arrowOffset = arrowHeight / 2;
        const gutter = opts.offset?.mainAxis ?? opts.gutter;
        const sideOffsetValue = typeof gutter === "number" ? gutter + arrowOffset : gutter ?? arrowOffset;
        const isOverlappingAnchor = shiftY > sideOffsetValue;
        const adjacentTransformOrigin = {
          top: `${transformX}px calc(100% + ${sideOffsetValue}px)`,
          bottom: `${transformX}px ${-sideOffsetValue}px`,
          left: `calc(100% + ${sideOffsetValue}px) ${transformY}px`,
          right: `${-sideOffsetValue}px ${transformY}px`
        }[side];
        const overlapTransformOrigin = `${transformX}px ${rects.reference.y + halfAnchorHeight - y}px`;
        const useOverlap = Boolean(opts.overlap) && axis === "y" && isOverlappingAnchor;
        elements.floating.style.setProperty(cssVars.transformOrigin.variable, useOverlap ? overlapTransformOrigin : adjacentTransformOrigin);
        return { data: { transformOrigin: useOverlap ? overlapTransformOrigin : adjacentTransformOrigin } };
      }
    };
  }
  var rectMiddleware = {
    name: "rects",
    fn({ rects }) {
      return { data: rects };
    }
  };
  var shiftArrowMiddleware = (arrowEl) => {
    if (!arrowEl) return;
    return {
      name: "shiftArrow",
      fn({ placement, middlewareData }) {
        if (!middlewareData.arrow) return {};
        const { x, y } = middlewareData.arrow;
        const dir = placement.split("-")[0];
        Object.assign(arrowEl.style, {
          left: x != null ? `${x}px` : "",
          top: y != null ? `${y}px` : "",
          [dir]: `calc(100% + ${cssVars.arrowOffset.reference})`
        });
        return {};
      }
    };
  };

  // node_modules/@zag-js/popper/dist/placement.mjs
  function getPlacementDetails(placement) {
    const [side, align] = placement.split("-");
    return {
      side,
      align,
      hasAlign: align != null
    };
  }
  function getPlacementSide(placement) {
    return placement.split("-")[0];
  }

  // node_modules/@zag-js/popper/dist/get-placement.mjs
  var defaultOptions = {
    strategy: "absolute",
    placement: "bottom",
    listeners: true,
    restoreStyles: false,
    applyStyles: true,
    gutter: 8,
    flip: true,
    slide: true,
    overlap: false,
    sameWidth: false,
    fitViewport: false,
    overflowPadding: 8,
    arrowPadding: 4
  };
  function roundByDpr(win, value) {
    const dpr = win.devicePixelRatio || 1;
    return Math.round(value * dpr) / dpr;
  }
  function isApproximatelyEqual(a, b) {
    return a != null && Math.abs(a - b) < 0.5;
  }
  function resolveBoundaryOption(boundary) {
    if (typeof boundary === "function") return boundary();
    if (boundary === "clipping-ancestors") return "clippingAncestors";
    return boundary;
  }
  function getArrowMiddleware(arrowElement, doc, opts) {
    const element = arrowElement || doc.createElement("div");
    return arrow2({
      element,
      padding: opts.arrowPadding
    });
  }
  function getOffsetMiddleware(arrowElement, opts) {
    if (isNull(opts.offset ?? opts.gutter)) return;
    return offset2(({ placement }) => {
      const arrowOffset = (arrowElement?.clientHeight || 0) / 2;
      const gutter = opts.offset?.mainAxis ?? opts.gutter;
      const mainAxis = typeof gutter === "number" ? gutter + arrowOffset : gutter ?? arrowOffset;
      const { hasAlign } = getPlacementDetails(placement);
      const shift3 = !hasAlign ? opts.shift : void 0;
      const crossAxis = opts.offset?.crossAxis ?? shift3;
      return compact({
        crossAxis,
        mainAxis,
        alignmentAxis: opts.shift
      });
    });
  }
  function getFlipMiddleware(opts) {
    if (!opts.flip) return;
    return flip2(() => {
      const boundary = resolveBoundaryOption(opts.boundary);
      return {
        ...boundary ? { boundary } : void 0,
        padding: opts.overflowPadding,
        fallbackPlacements: opts.flip === true ? void 0 : opts.flip
      };
    });
  }
  function getShiftMiddleware(opts) {
    if (!opts.slide && !opts.overlap) return;
    return shift2(() => {
      const boundary = resolveBoundaryOption(opts.boundary);
      return {
        ...boundary ? { boundary } : void 0,
        mainAxis: opts.slide,
        crossAxis: opts.overlap,
        padding: opts.overflowPadding,
        limiter: limitShift2()
      };
    });
  }
  function getSizeMiddleware(opts) {
    if (opts.sizeMiddleware === false && !opts.sameWidth && !opts.fitViewport) return;
    let lastReferenceWidth;
    let lastReferenceHeight;
    let lastAvailableWidth;
    let lastAvailableHeight;
    return size2(() => {
      const boundary = resolveBoundaryOption(opts.boundary);
      return {
        padding: opts.overflowPadding,
        ...boundary ? { boundary } : void 0,
        apply({ elements, rects, availableHeight, availableWidth }) {
          const floating = elements.floating;
          const referenceWidth = Math.round(rects.reference.width);
          const referenceHeight = Math.round(rects.reference.height);
          availableWidth = Math.floor(availableWidth);
          availableHeight = Math.floor(availableHeight);
          if (!isApproximatelyEqual(lastReferenceWidth, referenceWidth)) {
            floating.style.setProperty("--reference-width", `${referenceWidth}px`);
            lastReferenceWidth = referenceWidth;
          }
          if (!isApproximatelyEqual(lastReferenceHeight, referenceHeight)) {
            floating.style.setProperty("--reference-height", `${referenceHeight}px`);
            lastReferenceHeight = referenceHeight;
          }
          if (!isApproximatelyEqual(lastAvailableWidth, availableWidth)) {
            floating.style.setProperty("--available-width", `${availableWidth}px`);
            lastAvailableWidth = availableWidth;
          }
          if (!isApproximatelyEqual(lastAvailableHeight, availableHeight)) {
            floating.style.setProperty("--available-height", `${availableHeight}px`);
            lastAvailableHeight = availableHeight;
          }
        }
      };
    });
  }
  function hideWhenDetachedMiddleware(opts) {
    if (!opts.hideWhenDetached) return;
    return hide2(() => ({
      strategy: "referenceHidden",
      boundary: resolveBoundaryOption(opts.boundary) ?? "clippingAncestors"
    }));
  }
  function getAutoUpdateOptions(opts) {
    if (!opts) return {};
    if (opts === true) return {
      ancestorResize: true,
      ancestorScroll: true,
      elementResize: true,
      layoutShift: true
    };
    return opts;
  }
  var floatingStyleProps = [
    "transform",
    "visibility",
    "pointer-events",
    "--x",
    "--y",
    "--z-index",
    "z-index",
    "--reference-width",
    "--reference-height",
    "--available-width",
    "--available-height",
    "--transform-origin"
  ];
  var arrowStyleProps = [
    "top",
    "right",
    "bottom",
    "left"
  ];
  var managedZIndex = /* @__PURE__ */ new WeakSet();
  function syncZIndex(floating, content) {
    const inlineZIndex = floating.style.getPropertyValue("z-index");
    const isManaged = managedZIndex.has(floating);
    const ownsZIndex = isManaged && inlineZIndex === "var(--z-index)";
    if (isManaged && !ownsZIndex) managedZIndex.delete(floating);
    const zIndex = getComputedStyle(content).zIndex;
    if (zIndex === "auto") {
      if (ownsZIndex) {
        floating.style.removeProperty("z-index");
        managedZIndex.delete(floating);
      }
      return;
    }
    if (inlineZIndex && !ownsZIndex) return;
    floating.style.setProperty("--z-index", zIndex);
    floating.style.setProperty("z-index", "var(--z-index)");
    managedZIndex.add(floating);
  }
  function createStyleCleanup(el, props) {
    if (!el) return noop2;
    const prev2 = new Map(props.map((prop) => [prop, el.style.getPropertyValue(prop)]));
    return () => {
      prev2.forEach((value, prop) => {
        if (value) el.style.setProperty(prop, value);
        else el.style.removeProperty(prop);
      });
      if (el.style.length === 0) el.removeAttribute("style");
    };
  }
  function anchorIdentity(anchor) {
    if (anchor == null) return null;
    if (isHTMLElement(anchor)) return anchor;
    if (typeof anchor === "object" && anchor && "contextElement" in anchor && anchor.contextElement) return anchor.contextElement;
    return anchor;
  }
  function getPlacementImpl(referenceOrVirtual, floatingOrVirtual, opts = {}) {
    const resolveFloating = () => {
      return (typeof floatingOrVirtual === "function" ? floatingOrVirtual() : floatingOrVirtual) ?? null;
    };
    const resolveAnchor = () => {
      const raw = typeof referenceOrVirtual === "function" ? referenceOrVirtual() : referenceOrVirtual;
      return opts.getAnchorElement?.() ?? raw;
    };
    const resolveReference = () => {
      const anchor = resolveAnchor();
      if (!anchor && !opts.getAnchorRect) return null;
      return getAnchorElement(anchor, opts.getAnchorRect);
    };
    const options = Object.assign({}, defaultOptions, opts);
    let middleware = [];
    let cachedMiddlewareFloating = null;
    let restoreFloatingStyles;
    let restoreArrowStyles;
    function rebuildMiddlewareForFloating(floating) {
      restoreFloatingStyles?.();
      restoreArrowStyles?.();
      cachedMiddlewareFloating = floating;
      if (options.restoreStyles) {
        const restoreStyles = createStyleCleanup(floating, floatingStyleProps);
        restoreFloatingStyles = () => {
          restoreStyles();
          managedZIndex.delete(floating);
        };
      } else restoreFloatingStyles = void 0;
      const arrowEl = floating.querySelector("[data-part=arrow]");
      restoreArrowStyles = options.restoreStyles ? createStyleCleanup(arrowEl, arrowStyleProps) : void 0;
      middleware = [
        getOffsetMiddleware(arrowEl, options),
        getFlipMiddleware(options),
        getShiftMiddleware(options),
        getArrowMiddleware(arrowEl, floating.ownerDocument, options),
        shiftArrowMiddleware(arrowEl),
        createTransformOriginMiddleware({
          gutter: options.gutter,
          offset: options.offset,
          overlap: options.overlap
        }, arrowEl),
        getSizeMiddleware(options),
        hideWhenDetachedMiddleware(options),
        rectMiddleware
      ];
    }
    const { placement, strategy, onComplete, onPositioned } = options;
    let lastX;
    let lastY;
    let zIndexComputed = false;
    let lastAnchorForObserve = void 0;
    let lastFloatingForObserve = void 0;
    let cancelAutoUpdate = noop2;
    const autoUpdateOptions = getAutoUpdateOptions(options.listeners);
    function syncAutoUpdateObservers() {
      if (!options.listeners) return;
      const anchor = resolveAnchor();
      const reference = resolveReference();
      const floating = resolveFloating();
      if (!reference || !floating) return;
      if (anchorIdentity(anchor) !== anchorIdentity(lastAnchorForObserve) || floating !== lastFloatingForObserve) {
        cancelAutoUpdate();
        lastAnchorForObserve = anchor;
        lastFloatingForObserve = floating;
        cancelAutoUpdate = autoUpdate(reference, floating, runUpdate, autoUpdateOptions);
      }
    }
    async function updatePosition() {
      syncAutoUpdateObservers();
      const floating = resolveFloating();
      if (!floating) return;
      if (floating !== cachedMiddlewareFloating) {
        rebuildMiddlewareForFloating(floating);
        zIndexComputed = false;
      }
      const reference = resolveReference();
      if (!reference) return;
      const pos = await computePosition2(reference, floating, {
        placement,
        middleware,
        strategy
      });
      const win = getWindow(floating);
      const x = roundByDpr(win, pos.x);
      const y = roundByDpr(win, pos.y);
      onComplete?.({
        ...pos,
        x,
        y
      });
      if (options.applyStyles === false) return;
      if (!isApproximatelyEqual(lastX, x)) {
        floating.style.setProperty("--x", `${x}px`);
        lastX = x;
      }
      if (!isApproximatelyEqual(lastY, y)) {
        floating.style.setProperty("--y", `${y}px`);
        lastY = y;
      }
      if (options.hideWhenDetached) {
        if (pos.middlewareData.hide?.referenceHidden) {
          floating.style.setProperty("visibility", "hidden");
          floating.style.setProperty("pointer-events", "none");
        } else {
          floating.style.removeProperty("visibility");
          floating.style.removeProperty("pointer-events");
        }
      }
      if (!zIndexComputed) {
        const contentEl = floating.firstElementChild;
        if (contentEl) {
          syncZIndex(floating, contentEl);
          zIndexComputed = true;
        }
      }
    }
    async function runUpdate() {
      if (opts.updatePosition) {
        await opts.updatePosition({
          updatePosition,
          floatingElement: resolveFloating()
        });
        onPositioned?.({ placed: true });
      } else await updatePosition();
    }
    runUpdate();
    return () => {
      cancelAutoUpdate();
      restoreArrowStyles?.();
      restoreFloatingStyles?.();
      onPositioned?.({ placed: false });
    };
  }
  function getPlacement(referenceOrFn, floatingOrFn, opts = {}) {
    const { defer, ...options } = opts;
    const func = defer ? raf : (v) => v();
    const cleanups = [];
    cleanups.push(func(() => {
      cleanups.push(getPlacementImpl(referenceOrFn, floatingOrFn, options));
    }));
    return () => {
      cleanups.forEach((fn) => fn?.());
    };
  }

  // node_modules/@zag-js/popper/dist/get-styles.mjs
  var ARROW_FLOATING_STYLE = {
    bottom: "rotate(45deg)",
    left: "rotate(135deg)",
    top: "rotate(225deg)",
    right: "rotate(315deg)"
  };
  function getPlacementStyles(options = {}) {
    const { placement, sameWidth, fitViewport, strategy = "absolute", applyStyles = true } = options;
    return {
      arrow: {
        position: "absolute",
        width: cssVars.arrowSize.reference,
        height: cssVars.arrowSize.reference,
        [cssVars.arrowSizeHalf.variable]: `calc(${cssVars.arrowSize.reference} / 2)`,
        [cssVars.arrowOffset.variable]: `calc(${cssVars.arrowSizeHalf.reference} * -1)`
      },
      arrowTip: {
        transform: placement ? ARROW_FLOATING_STYLE[placement.split("-")[0]] : void 0,
        background: cssVars.arrowBg.reference,
        top: "0",
        left: "0",
        width: "100%",
        height: "100%",
        position: "absolute",
        zIndex: "inherit"
      },
      floating: {
        position: strategy,
        isolation: "isolate",
        minWidth: sameWidth ? void 0 : "max-content",
        width: sameWidth ? "var(--reference-width)" : void 0,
        maxWidth: fitViewport ? "var(--available-width)" : void 0,
        maxHeight: fitViewport ? "var(--available-height)" : void 0,
        pointerEvents: !placement ? "none" : void 0,
        top: "0px",
        left: "0px",
        transform: placement ? "translate3d(var(--x, 0), var(--y, -100vh), 0)" : "translate3d(0, -100vh, 0)",
        zIndex: applyStyles === false ? "var(--z-index)" : void 0
      }
    };
  }

  // node_modules/@zag-js/combobox/dist/combobox.dom.mjs
  var getRootId = (ctx) => ctx.ids?.root ?? `combobox:${ctx.id}`;
  var getLabelId = (ctx) => ctx.ids?.label ?? `combobox:${ctx.id}:label`;
  var getControlId = (ctx) => ctx.ids?.control ?? `combobox:${ctx.id}:control`;
  var getInputId = (ctx) => ctx.ids?.input ?? `combobox:${ctx.id}:input`;
  var getContentId2 = (ctx) => ctx.ids?.content ?? `combobox:${ctx.id}:content`;
  var getPositionerId2 = (ctx) => ctx.ids?.positioner ?? `combobox:${ctx.id}:popper`;
  var getTriggerId2 = (ctx) => ctx.ids?.trigger ?? `combobox:${ctx.id}:toggle-btn`;
  var getClearTriggerId = (ctx) => ctx.ids?.clearTrigger ?? `combobox:${ctx.id}:clear-btn`;
  var getItemGroupId = (ctx, id) => ctx.ids?.itemGroup?.(id) ?? `combobox:${ctx.id}:optgroup:${id}`;
  var getItemGroupLabelId = (ctx, id) => ctx.ids?.itemGroupLabel?.(id) ?? `combobox:${ctx.id}:optgroup-label:${id}`;
  var getItemId = (ctx, id) => ctx.ids?.item?.(id) ?? `combobox:${ctx.id}:option:${id}`;
  var getRootEl = (ctx) => ctx.getById(getRootId(ctx));
  var getContentEl2 = (ctx) => ctx.getById(getContentId2(ctx));
  var getInputEl = (ctx) => ctx.getById(getInputId(ctx));
  var getPositionerEl2 = (ctx) => ctx.getById(getPositionerId2(ctx));
  var getControlEl = (ctx) => ctx.getById(getControlId(ctx));
  var getTriggerEl2 = (ctx) => ctx.getById(getTriggerId2(ctx));
  var getClearTriggerEl = (ctx) => ctx.getById(getClearTriggerId(ctx));
  var getItemEl = (ctx, value) => {
    if (value == null) return null;
    const selector = `[role=option][data-value="${CSS.escape(value)}"]`;
    return query(getContentEl2(ctx), selector);
  };
  var focusInputEl = (ctx) => {
    const inputEl = getInputEl(ctx);
    if (!ctx.isActiveElement(inputEl)) inputEl?.focus({ preventScroll: true });
    setCaretToEnd(inputEl);
  };
  var focusTriggerEl = (ctx) => {
    const triggerEl = getTriggerEl2(ctx);
    if (ctx.isActiveElement(triggerEl)) return;
    triggerEl?.focus({ preventScroll: true });
  };
  var getLabelEl = (ctx) => ctx.getById(getLabelId(ctx));

  // node_modules/@zag-js/combobox/dist/combobox.translations.mjs
  var defaultTranslations = {
    triggerLabel: "Toggle suggestions",
    clearTriggerLabel: "Clear value",
    resultsCount: (count) => count === 1 ? "1 result" : `${count} results`,
    noResults: "No results",
    loading: "Loading results",
    highlightedItem: ({ label, selected }) => selected ? `${label}, selected` : label
  };

  // node_modules/@zag-js/combobox/dist/combobox.connect.mjs
  function connect2(service, normalize) {
    const { context, prop, state: state2, send, scope, computed } = service;
    const rendered = context.get("rendered");
    const translations = mergeWithDefault(defaultTranslations, prop("translations"));
    const collection2 = prop("collection");
    const disabled = !!prop("disabled");
    const interactive = computed("isInteractive");
    const invalid = !!prop("invalid");
    const required = !!prop("required");
    const readOnly = !!prop("readOnly");
    const open = state2.hasTag("open");
    const loading = !!prop("loading");
    const focused = state2.hasTag("focused");
    const composite = prop("composite");
    const highlightedValue = context.get("highlightedValue");
    const currentPlacement = context.get("currentPlacement");
    const currentPlacementSide = currentPlacement ? getPlacementSide(currentPlacement) : void 0;
    const popperStyles = getPlacementStyles({
      ...prop("positioning"),
      placement: currentPlacement
    });
    function getItemState(props) {
      const itemDisabled = collection2.getItemDisabled(props.item);
      const value = collection2.getItemValue(props.item);
      ensure(value, () => `[zag-js] No value found for item ${JSON.stringify(props.item)}`);
      return {
        value,
        disabled: Boolean(disabled || itemDisabled),
        highlighted: highlightedValue === value,
        selected: context.get("value").includes(value)
      };
    }
    return {
      focused,
      open,
      loading,
      inputValue: context.get("inputValue"),
      highlightedValue,
      highlightedItem: context.get("highlightedItem"),
      value: context.get("value"),
      valueAsString: computed("valueAsString"),
      hasSelectedItems: computed("hasSelectedItems"),
      selectedItems: computed("selectedItems"),
      collection: prop("collection"),
      multiple: !!prop("multiple"),
      disabled: !!disabled,
      syncSelectedItems() {
        send({ type: "SELECTED_ITEMS.SYNC" });
      },
      reposition(options = {}) {
        send({
          type: "POSITIONING.SET",
          options
        });
      },
      setHighlightValue(value) {
        send({
          type: "HIGHLIGHTED_VALUE.SET",
          value
        });
      },
      clearHighlightValue() {
        send({ type: "HIGHLIGHTED_VALUE.CLEAR" });
      },
      selectValue(value) {
        send({
          type: "ITEM.SELECT",
          value
        });
      },
      setValue(value) {
        send({
          type: "VALUE.SET",
          value
        });
      },
      setInputValue(value, reason = "script") {
        send({
          type: "INPUT_VALUE.SET",
          value,
          src: reason
        });
      },
      clearValue(value) {
        if (value != null) send({
          type: "ITEM.CLEAR",
          value
        });
        else send({ type: "VALUE.CLEAR" });
      },
      focus() {
        getInputEl(scope)?.focus();
      },
      setOpen(nextOpen, reason = "script") {
        send({
          type: nextOpen ? "OPEN" : "CLOSE",
          src: reason,
          replaces: "open"
        });
      },
      getRootProps() {
        return normalize.element({
          ...parts2.root.attrs,
          dir: prop("dir"),
          id: getRootId(scope),
          "data-invalid": dataAttr(invalid),
          "data-readonly": dataAttr(readOnly)
        });
      },
      getLabelProps() {
        return normalize.label({
          ...parts2.label.attrs,
          dir: prop("dir"),
          htmlFor: getInputId(scope),
          id: getLabelId(scope),
          "data-readonly": dataAttr(readOnly),
          "data-disabled": dataAttr(disabled),
          "data-invalid": dataAttr(invalid),
          "data-required": dataAttr(required),
          "data-focus": dataAttr(focused),
          onClick(event) {
            if (composite) return;
            event.preventDefault();
            getTriggerEl2(scope)?.focus({ preventScroll: true });
          }
        });
      },
      getControlProps() {
        return normalize.element({
          ...parts2.control.attrs,
          dir: prop("dir"),
          id: getControlId(scope),
          "data-state": open ? "open" : "closed",
          "data-focus": dataAttr(focused),
          "data-disabled": dataAttr(disabled),
          "data-invalid": dataAttr(invalid)
        });
      },
      getPositionerProps() {
        return normalize.element({
          ...parts2.positioner.attrs,
          dir: prop("dir"),
          id: getPositionerId2(scope),
          style: popperStyles.floating
        });
      },
      getInputProps() {
        return normalize.input({
          ...parts2.input.attrs,
          dir: prop("dir"),
          "aria-invalid": ariaAttr(invalid),
          "data-invalid": dataAttr(invalid),
          "data-autofocus": dataAttr(prop("autoFocus")),
          name: prop("name"),
          form: prop("form"),
          disabled,
          required: prop("required"),
          autoComplete: "off",
          autoCorrect: "off",
          autoCapitalize: "none",
          spellCheck: "false",
          readOnly,
          placeholder: prop("placeholder"),
          id: getInputId(scope),
          type: "text",
          role: "combobox",
          defaultValue: context.get("inputValue"),
          "aria-autocomplete": computed("autoComplete") ? "both" : "list",
          "aria-controls": getContentId2(scope),
          "aria-expanded": open,
          "data-state": open ? "open" : "closed",
          "aria-activedescendant": highlightedValue ? getItemId(scope, highlightedValue) : void 0,
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!prop("openOnClick")) return;
            if (!interactive) return;
            send({
              type: "INPUT.CLICK",
              src: "input-click"
            });
          },
          onFocus() {
            if (disabled) return;
            send({ type: "INPUT.FOCUS" });
          },
          onBlur() {
            if (disabled) return;
            send({ type: "INPUT.BLUR" });
          },
          onChange(event) {
            send({
              type: "INPUT.CHANGE",
              value: event.currentTarget.value,
              src: "input-change"
            });
          },
          onKeyDown(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            if (isComposingEvent(event)) return;
            if ((event.ctrlKey || event.shiftKey) && event.key !== "Enter") return;
            const openOnKeyPress = prop("openOnKeyPress");
            const isModifierKey2 = event.ctrlKey || event.metaKey || event.shiftKey;
            const keypress = true;
            (0, {
              ArrowDown(event2) {
                if (!openOnKeyPress && !open) return;
                send({
                  type: event2.altKey ? "OPEN" : "INPUT.ARROW_DOWN",
                  keypress,
                  src: "arrow-key"
                });
                event2.preventDefault();
              },
              ArrowUp() {
                if (!openOnKeyPress && !open) return;
                send({
                  type: event.altKey ? "CLOSE" : "INPUT.ARROW_UP",
                  keypress,
                  src: "arrow-key"
                });
                event.preventDefault();
              },
              Home(event2) {
                if (isModifierKey2) return;
                send({
                  type: "INPUT.HOME",
                  keypress
                });
                if (open) event2.preventDefault();
              },
              End(event2) {
                if (isModifierKey2) return;
                send({
                  type: "INPUT.END",
                  keypress
                });
                if (open) event2.preventDefault();
              },
              Enter(event2) {
                send({
                  type: "INPUT.ENTER",
                  keypress,
                  src: "item-select",
                  modifiers: getModifierKeys(event2)
                });
                const hasHighlight = highlightedValue != null;
                const alwaysSubmit = prop("alwaysSubmitOnEnter");
                const willBeRejected = computed("isCustomValue") && !prop("allowCustomValue");
                if (open && !alwaysSubmit && (hasHighlight || willBeRejected)) event2.preventDefault();
                if (highlightedValue == null) return;
                const itemEl = getItemEl(scope, highlightedValue);
                if (isAnchorElement(itemEl)) prop("navigate")?.({
                  value: highlightedValue,
                  node: itemEl,
                  href: itemEl.href,
                  modifiers: getModifierKeys(event2)
                });
              },
              Escape() {
                send({
                  type: "INPUT.ESCAPE",
                  keypress,
                  src: "escape-key"
                });
                event.preventDefault();
              }
            }[getEventKey(event, { dir: prop("dir") })])?.(event);
          }
        });
      },
      getTriggerProps(props = {}) {
        return normalize.button({
          ...parts2.trigger.attrs,
          dir: prop("dir"),
          id: getTriggerId2(scope),
          "aria-haspopup": composite ? "listbox" : "dialog",
          type: "button",
          tabIndex: props.focusable ? void 0 : -1,
          "aria-label": translations.triggerLabel,
          "aria-expanded": open,
          "data-state": open ? "open" : "closed",
          "aria-controls": open ? getContentId2(scope) : void 0,
          disabled,
          "data-invalid": dataAttr(invalid),
          "data-focusable": dataAttr(props.focusable),
          "data-readonly": dataAttr(readOnly),
          "data-disabled": dataAttr(disabled),
          onFocus() {
            if (!props.focusable) return;
            send({
              type: "INPUT.FOCUS",
              src: "trigger"
            });
          },
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            if (!isLeftClick(event)) return;
            send({
              type: "TRIGGER.CLICK",
              src: "trigger-click"
            });
          },
          onPointerDown(event) {
            if (!interactive) return;
            if (event.pointerType === "touch") return;
            if (!isLeftClick(event)) return;
            event.preventDefault();
            queueMicrotask(() => {
              focusInputEl(scope);
            });
          },
          onKeyDown(event) {
            if (event.defaultPrevented) return;
            if (composite) return;
            const exec = {
              ArrowDown() {
                send({
                  type: "INPUT.ARROW_DOWN",
                  src: "arrow-key"
                });
              },
              ArrowUp() {
                send({
                  type: "INPUT.ARROW_UP",
                  src: "arrow-key"
                });
              }
            }[getEventKey(event, { dir: prop("dir") })];
            if (exec) {
              exec(event);
              event.preventDefault();
            }
          }
        });
      },
      getContentProps() {
        return normalize.element({
          ...parts2.content.attrs,
          dir: prop("dir"),
          id: getContentId2(scope),
          role: !composite ? "dialog" : "listbox",
          tabIndex: -1,
          hidden: !open,
          "data-state": open ? "open" : "closed",
          "data-placement": currentPlacement,
          "data-side": currentPlacementSide,
          "aria-labelledby": rendered.label ? getLabelId(scope) : void 0,
          "aria-multiselectable": prop("multiple") && composite ? true : void 0,
          "aria-busy": composite ? ariaAttr(loading) : void 0,
          "data-empty": dataAttr(collection2.size === 0),
          "data-loading": dataAttr(loading),
          onPointerDown(event) {
            if (!isLeftClick(event)) return;
            event.preventDefault();
          }
        });
      },
      getListProps() {
        return normalize.element({
          ...parts2.list.attrs,
          role: !composite ? "listbox" : void 0,
          "data-empty": dataAttr(collection2.size === 0),
          "aria-labelledby": rendered.label ? getLabelId(scope) : void 0,
          "aria-multiselectable": prop("multiple") && !composite ? true : void 0,
          "aria-busy": !composite ? ariaAttr(loading) : void 0,
          "data-loading": dataAttr(loading)
        });
      },
      getClearTriggerProps() {
        return normalize.button({
          ...parts2.clearTrigger.attrs,
          dir: prop("dir"),
          id: getClearTriggerId(scope),
          type: "button",
          tabIndex: -1,
          disabled,
          "data-invalid": dataAttr(invalid),
          "aria-label": translations.clearTriggerLabel,
          "aria-controls": getInputId(scope),
          hidden: !context.get("value").length,
          onPointerDown(event) {
            if (!isLeftClick(event)) return;
            event.preventDefault();
          },
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            send({
              type: "VALUE.CLEAR",
              src: "clear-trigger"
            });
          }
        });
      },
      getItemState,
      getItemProps(props) {
        const itemState = getItemState(props);
        const value = itemState.value;
        return normalize.element({
          ...parts2.item.attrs,
          dir: prop("dir"),
          id: getItemId(scope, value),
          role: "option",
          tabIndex: -1,
          "data-highlighted": dataAttr(itemState.highlighted),
          "data-state": itemState.selected ? "checked" : "unchecked",
          "aria-selected": itemState.selected,
          "aria-disabled": ariaAttr(itemState.disabled),
          "data-disabled": dataAttr(itemState.disabled),
          "data-value": itemState.value,
          onPointerMove() {
            if (itemState.disabled) return;
            if (getInteractionModality() !== "pointer") return;
            if (itemState.highlighted) return;
            send({
              type: "ITEM.POINTER_MOVE",
              value
            });
          },
          onPointerLeave() {
            if (props.persistFocus) return;
            if (itemState.disabled) return;
            if (getInteractionModality() !== "pointer") return;
            send({
              type: "ITEM.POINTER_LEAVE",
              value
            });
          },
          onClick(event) {
            if (isContextMenuEvent(event)) return;
            if (itemState.disabled) return;
            send({
              type: "ITEM.CLICK",
              src: "item-select",
              value,
              modifiers: getModifierKeys(event)
            });
          }
        });
      },
      getItemTextProps(props) {
        const itemState = getItemState(props);
        return normalize.element({
          ...parts2.itemText.attrs,
          dir: prop("dir"),
          "data-state": itemState.selected ? "checked" : "unchecked",
          "data-disabled": dataAttr(itemState.disabled),
          "data-highlighted": dataAttr(itemState.highlighted)
        });
      },
      getItemIndicatorProps(props) {
        const itemState = getItemState(props);
        return normalize.element({
          "aria-hidden": true,
          ...parts2.itemIndicator.attrs,
          dir: prop("dir"),
          "data-state": itemState.selected ? "checked" : "unchecked",
          hidden: !itemState.selected
        });
      },
      getItemGroupProps(props) {
        const { id } = props;
        return normalize.element({
          ...parts2.itemGroup.attrs,
          dir: prop("dir"),
          id: getItemGroupId(scope, id),
          "aria-labelledby": getItemGroupLabelId(scope, id),
          "data-empty": dataAttr(collection2.size === 0),
          role: "group"
        });
      },
      getItemGroupLabelProps(props) {
        const { htmlFor } = props;
        return normalize.element({
          ...parts2.itemGroupLabel.attrs,
          dir: prop("dir"),
          id: getItemGroupLabelId(scope, htmlFor),
          role: "presentation"
        });
      }
    };
  }

  // node_modules/@zag-js/live-region/dist/index.mjs
  var DEBUG_ID = "__live-region-debug__";
  var DEBUG_STYLES = "position:fixed;inset-inline:0;bottom:0;z-index:2147483647;padding:12px 16px;background:black;color:white;font-size:14px;line-height:20px;text-align:center;pointer-events:none;";
  var MIN_DELAY = 100;
  var INITIAL_DELAY = 200;
  var HIDDEN_STYLES = {
    border: "0",
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: "0",
    position: "absolute",
    width: "1px",
    whiteSpace: "nowrap",
    wordWrap: "normal"
  };
  function createLiveRegion(opts = {}) {
    const { level = "polite", document: doc = document, root, delay: _delay = 0, debug = false } = opts;
    const win = doc.defaultView ?? window;
    const getParent = () => (typeof root === "function" ? root() : root) ?? doc.body;
    let timer;
    function getDebugRegion() {
      if (!debug) return;
      let debugRegion = doc.getElementById(DEBUG_ID);
      if (debugRegion) return debugRegion;
      debugRegion = doc.createElement("div");
      debugRegion.id = DEBUG_ID;
      debugRegion.dataset.liveAnnouncerDebug = "true";
      debugRegion.setAttribute("aria-hidden", "true");
      debugRegion.style.cssText = DEBUG_STYLES;
      getParent().appendChild(debugRegion);
      return debugRegion;
    }
    function createRegion() {
      const el = doc.createElement("span");
      el.dataset.liveAnnouncer = "true";
      el.setAttribute("aria-live", level);
      el.setAttribute("aria-atomic", "true");
      el.setAttribute("role", level === "assertive" ? "alert" : "status");
      Object.assign(el.style, HIDDEN_STYLES);
      getParent().appendChild(el);
      readyAt = Date.now() + INITIAL_DELAY;
      return el;
    }
    let readyAt = 0;
    let region = createRegion();
    function cancel() {
      win.clearTimeout(timer);
      timer = void 0;
    }
    function announce(message, delay2 = _delay) {
      cancel();
      if (!region?.isConnected) region = createRegion();
      const target = region;
      target.textContent = "";
      timer = win.setTimeout(() => {
        timer = void 0;
        target.textContent = message;
        const debugRegion = getDebugRegion();
        if (debugRegion) debugRegion.textContent = message;
      }, Math.max(delay2, MIN_DELAY, readyAt - Date.now()));
    }
    function destroy() {
      cancel();
      region?.remove();
      region = null;
      if (debug) doc.getElementById(DEBUG_ID)?.remove();
    }
    return {
      announce,
      cancel,
      destroy,
      toJSON() {
        return "live-region";
      }
    };
  }

  // node_modules/@zag-js/combobox/dist/combobox.machine.mjs
  var { guards, createMachine: createMachine2, choose } = setup();
  var { and, not } = guards;
  var RESULTS_ANNOUNCEMENT_DELAY = 1e3;
  var machine2 = createMachine2({
    props({ props }) {
      return {
        loopFocus: true,
        openOnClick: false,
        defaultValue: [],
        defaultInputValue: "",
        closeOnSelect: !props.multiple,
        allowCustomValue: false,
        alwaysSubmitOnEnter: false,
        inputBehavior: "none",
        selectionBehavior: props.multiple ? "clear" : "replace",
        openOnKeyPress: true,
        openOnChange: true,
        composite: true,
        navigate(details) {
          clickIfLink(details.node, details.modifiers);
        },
        collection: collection.empty(),
        ...props,
        positioning: {
          placement: "bottom",
          sameWidth: true,
          ...props.positioning
        }
      };
    },
    initialState({ prop }) {
      return prop("open") || prop("defaultOpen") ? "open.suggesting" : "closed.idle";
    },
    refs() {
      return {
        liveRegion: null,
        resultsRegion: null,
        initialFocusFrame: AnimationFrame.create(),
        finalFocusFrame: AnimationFrame.create(),
        highlightFrame: AnimationFrame.create()
      };
    },
    effects: ["trackRenderedElements"],
    exit: [
      "cancelInitialFocus",
      "cancelFinalFocus",
      "cancelHighlightFrame"
    ],
    context({ prop, bindable: bindable2, getContext, getEvent }) {
      const initialValue = prop("value") ?? prop("defaultValue") ?? [];
      const initialSelectedItems = prop("collection").findMany(initialValue);
      return {
        rendered: bindable2(() => ({ defaultValue: { label: true } })),
        currentPlacement: bindable2(() => ({ defaultValue: void 0 })),
        value: bindable2(() => ({
          defaultValue: prop("defaultValue"),
          value: prop("value"),
          isEqual: isEqual2,
          hash(value) {
            return value.join(",");
          },
          onChange(value) {
            const context = getContext();
            const collection2 = prop("collection");
            const selectedItemMap = context.get("selectedItemMap");
            const proposed = deriveSelectionState({
              values: value,
              collection: collection2,
              selectedItemMap
            });
            const effectiveValue = prop("value") ?? value;
            const effective = effectiveValue === value ? proposed : deriveSelectionState({
              values: effectiveValue,
              collection: collection2,
              selectedItemMap: proposed.nextSelectedItemMap
            });
            context.set("selectedItemMap", effective.nextSelectedItemMap);
            prop("onValueChange")?.({
              value,
              items: proposed.selectedItems
            });
          }
        })),
        highlightedValue: bindable2(() => ({
          defaultValue: prop("defaultHighlightedValue") || null,
          value: prop("highlightedValue"),
          onChange(value) {
            const item = prop("collection").find(value);
            prop("onHighlightChange")?.({
              highlightedValue: value,
              highlightedItem: item
            });
          }
        })),
        inputValue: bindable2(() => {
          let inputValue = prop("inputValue") || prop("defaultInputValue");
          const value = prop("value") || prop("defaultValue");
          if (!inputValue.trim() && !prop("multiple")) {
            const valueAsString = prop("collection").stringifyMany(value);
            inputValue = match(prop("selectionBehavior"), {
              preserve: inputValue || valueAsString,
              replace: valueAsString,
              clear: ""
            });
          }
          return {
            defaultValue: inputValue,
            value: prop("inputValue"),
            onChange(value2) {
              const event = getEvent();
              const reason = (event.previousEvent || event).src;
              prop("onInputValueChange")?.({
                inputValue: value2,
                reason
              });
            }
          };
        }),
        highlightedItem: bindable2(() => {
          const highlightedValue = prop("highlightedValue");
          return { defaultValue: prop("collection").find(highlightedValue) };
        }),
        selectedItemMap: bindable2(() => {
          return { defaultValue: createSelectedItemMap({
            selectedItems: initialSelectedItems,
            collection: prop("collection")
          }) };
        })
      };
    },
    computed: {
      isInputValueEmpty: ({ context }) => context.get("inputValue").length === 0,
      isInteractive: ({ prop }) => !(prop("readOnly") || prop("disabled")),
      autoComplete: ({ prop }) => prop("inputBehavior") === "autocomplete",
      autoHighlight: ({ prop }) => prop("inputBehavior") === "autohighlight",
      hasSelectedItems: ({ context }) => context.get("value").length > 0,
      selectedItems: ({ context, prop }) => resolveSelectedItems({
        values: context.get("value"),
        collection: prop("collection"),
        selectedItemMap: context.get("selectedItemMap")
      }),
      valueAsString: ({ computed, prop }) => prop("collection").stringifyItems(computed("selectedItems")),
      isCustomValue: ({ context, computed }) => context.get("inputValue") !== computed("valueAsString")
    },
    watch({ context, prop, track, action, send }) {
      track([() => context.hash("value")], () => {
        action(["syncSelectedItems"]);
      });
      track([() => context.get("inputValue")], () => {
        action(["syncInputValue", "announceResults"]);
      });
      track([() => context.get("highlightedValue")], () => {
        action([
          "syncHighlightedItem",
          "autofillInputValue",
          "announceHighlightedItem"
        ]);
      });
      track([() => prop("open")], () => {
        action(["toggleVisibility"]);
      });
      track([() => prop("collection").toString()], () => {
        send({ type: "CHILDREN_CHANGE" });
        action(["announceResults"]);
      });
      track([() => prop("loading")], () => {
        action(["announceResults"]);
      });
    },
    on: {
      "SELECTED_ITEMS.SYNC": { actions: ["syncSelectedItems"] },
      "HIGHLIGHTED_VALUE.SET": { actions: ["setHighlightedValue"] },
      "HIGHLIGHTED_VALUE.CLEAR": { actions: ["clearHighlightedValue"] },
      "ITEM.SELECT": { actions: ["selectItem"] },
      "ITEM.CLEAR": { actions: ["clearItem"] },
      "VALUE.SET": { actions: ["setValue"] },
      "INPUT_VALUE.SET": { actions: ["setInputValue"] },
      "POSITIONING.SET": { actions: ["reposition"] }
    },
    entry: choose([{
      guard: "autoFocus",
      actions: ["setInitialFocus"]
    }]),
    states: {
      closed: {
        tags: ["closed"],
        initial: "idle",
        states: {
          idle: {
            tags: ["idle"],
            entry: ["clearHighlightedValue"],
            on: {
              "CONTROLLED.OPEN": {
                target: "open.interacting",
                actions: ["setInitialFocus"]
              },
              "TRIGGER.CLICK": [{
                guard: "isOpenControlled",
                actions: [
                  "setInitialFocus",
                  "highlightFirstSelectedItem",
                  "invokeOnOpen"
                ]
              }, {
                target: "open.interacting",
                actions: [
                  "setInitialFocus",
                  "highlightFirstSelectedItem",
                  "invokeOnOpen"
                ]
              }],
              "INPUT.CLICK": [{
                guard: "isOpenControlled",
                actions: ["highlightFirstSelectedItem", "invokeOnOpen"]
              }, {
                target: "open.interacting",
                actions: ["highlightFirstSelectedItem", "invokeOnOpen"]
              }],
              "INPUT.FOCUS": { target: "focused" },
              OPEN: [{
                guard: "isOpenControlled",
                actions: ["invokeOnOpen"]
              }, {
                target: "open.interacting",
                actions: ["setInitialFocus", "invokeOnOpen"]
              }],
              "VALUE.CLEAR": {
                target: "focused",
                actions: [
                  "clearInputValue",
                  "clearSelectedItems",
                  "setInitialFocus"
                ]
              }
            }
          },
          focused: {
            tags: ["focused"],
            entry: ["clearHighlightedValue"],
            exit: ["cancelFinalFocus"],
            on: {
              "CONTROLLED.OPEN": [{
                guard: "isChangeEvent",
                target: "open.suggesting"
              }, { target: "open.interacting" }],
              "INPUT.CHANGE": [
                {
                  guard: and("isOpenControlled", "openOnChange"),
                  actions: [
                    "setInputValue",
                    "invokeOnOpen",
                    "highlightFirstItemIfNeeded"
                  ]
                },
                {
                  guard: "openOnChange",
                  target: "open.suggesting",
                  actions: [
                    "setInputValue",
                    "invokeOnOpen",
                    "highlightFirstItemIfNeeded"
                  ]
                },
                { actions: ["setInputValue"] }
              ],
              "LAYER.INTERACT_OUTSIDE": { target: "idle" },
              "INPUT.ESCAPE": {
                guard: and("isCustomValue", not("allowCustomValue")),
                actions: ["revertInputValue"]
              },
              "INPUT.BLUR": { target: "idle" },
              "INPUT.CLICK": [{
                guard: "isOpenControlled",
                actions: ["highlightFirstSelectedItem", "invokeOnOpen"]
              }, {
                target: "open.interacting",
                actions: ["highlightFirstSelectedItem", "invokeOnOpen"]
              }],
              "TRIGGER.CLICK": [{
                guard: "isOpenControlled",
                actions: [
                  "setInitialFocus",
                  "highlightFirstSelectedItem",
                  "invokeOnOpen"
                ]
              }, {
                target: "open.interacting",
                actions: [
                  "setInitialFocus",
                  "highlightFirstSelectedItem",
                  "invokeOnOpen"
                ]
              }],
              "INPUT.ARROW_DOWN": [
                {
                  guard: and("isOpenControlled", "autoComplete"),
                  actions: ["invokeOnOpen"]
                },
                {
                  guard: "autoComplete",
                  target: "open.interacting",
                  actions: ["invokeOnOpen"]
                },
                {
                  guard: "isOpenControlled",
                  actions: ["highlightFirstOrSelectedItem", "invokeOnOpen"]
                },
                {
                  target: "open.interacting",
                  actions: ["highlightFirstOrSelectedItem", "invokeOnOpen"]
                }
              ],
              "INPUT.ARROW_UP": [
                {
                  guard: and("isOpenControlled", "autoComplete"),
                  actions: ["invokeOnOpen"]
                },
                {
                  guard: "autoComplete",
                  target: "open.interacting",
                  actions: ["invokeOnOpen"]
                },
                {
                  guard: "isOpenControlled",
                  actions: ["highlightLastOrSelectedItem", "invokeOnOpen"]
                },
                {
                  target: "open.interacting",
                  actions: ["highlightLastOrSelectedItem", "invokeOnOpen"]
                }
              ],
              OPEN: [{
                guard: "isOpenControlled",
                actions: ["invokeOnOpen"]
              }, {
                target: "open.interacting",
                actions: ["invokeOnOpen"]
              }],
              "VALUE.CLEAR": { actions: ["clearInputValue", "clearSelectedItems"] }
            }
          }
        }
      },
      open: {
        tags: ["open", "focused"],
        exit: ["cancelHighlightFrame"],
        effects: [
          "trackFocusVisible",
          "scrollToHighlightedItem",
          "trackDismissableLayer",
          "trackPlacement",
          "trackLiveRegion"
        ],
        on: {
          "CONTROLLED.CLOSE": [{
            guard: "restoreFocus",
            target: "closed.focused",
            actions: ["setFinalFocus"]
          }, { target: "closed.idle" }],
          "INPUT.ENTER": [
            {
              guard: and("isOpenControlled", "isCustomValue", not("hasHighlightedItem"), not("allowCustomValue")),
              actions: ["revertInputValue", "invokeOnClose"]
            },
            {
              guard: and("isCustomValue", not("hasHighlightedItem"), not("allowCustomValue")),
              target: "closed.focused",
              actions: ["revertInputValue", "invokeOnClose"]
            },
            {
              guard: and("isOpenControlled", "closeOnSelect"),
              actions: ["selectHighlightedItem", "invokeOnClose"]
            },
            {
              guard: "closeOnSelect",
              target: "closed.focused",
              actions: [
                "selectHighlightedItem",
                "invokeOnClose",
                "setFinalFocus"
              ]
            },
            { actions: ["selectHighlightedItem"] }
          ],
          "ITEM.CLICK": [
            {
              guard: and("isOpenControlled", "closeOnSelect"),
              actions: ["selectItem", "invokeOnClose"]
            },
            {
              guard: "closeOnSelect",
              target: "closed.focused",
              actions: [
                "selectItem",
                "invokeOnClose",
                "setFinalFocus"
              ]
            },
            { actions: ["selectItem"] }
          ],
          "TRIGGER.CLICK": [{
            guard: "isOpenControlled",
            actions: ["invokeOnClose"]
          }, {
            target: "closed.focused",
            actions: ["invokeOnClose"]
          }],
          "LAYER.INTERACT_OUTSIDE": [
            {
              guard: and("isOpenControlled", "isCustomValue", not("allowCustomValue")),
              actions: ["revertInputValue", "invokeOnClose"]
            },
            {
              guard: and("isCustomValue", not("allowCustomValue")),
              target: "closed.idle",
              actions: ["revertInputValue", "invokeOnClose"]
            },
            {
              guard: "isOpenControlled",
              actions: ["invokeOnClose"]
            },
            {
              target: "closed.idle",
              actions: ["invokeOnClose"]
            }
          ],
          CLOSE: [{
            guard: "isOpenControlled",
            actions: ["invokeOnClose"]
          }, {
            target: "closed.focused",
            actions: ["invokeOnClose", "setFinalFocus"]
          }],
          "VALUE.CLEAR": [{
            guard: "isOpenControlled",
            actions: [
              "clearInputValue",
              "clearSelectedItems",
              "invokeOnClose",
              "scrollContentToTop"
            ]
          }, {
            target: "closed.focused",
            actions: [
              "clearInputValue",
              "clearSelectedItems",
              "invokeOnClose",
              "setFinalFocus"
            ]
          }]
        },
        initial: "interacting",
        states: {
          interacting: { on: {
            CHILDREN_CHANGE: [
              {
                guard: and("isHighlightedItemRemoved", "hasCollectionItems", "autoHighlight"),
                actions: ["clearHighlightedValue", "highlightFirstItem"]
              },
              {
                guard: "isHighlightedItemRemoved",
                actions: ["clearHighlightedValue"]
              },
              { actions: ["scrollToHighlightedItem"] }
            ],
            "INPUT.HOME": { actions: ["highlightFirstItem"] },
            "INPUT.END": { actions: ["highlightLastItem"] },
            "INPUT.ARROW_DOWN": [{
              guard: and("autoComplete", "isLastItemHighlighted"),
              actions: ["clearHighlightedValue", "scrollContentToTop"]
            }, { actions: ["highlightNextItem"] }],
            "INPUT.ARROW_UP": [{
              guard: and("autoComplete", "isFirstItemHighlighted"),
              actions: ["clearHighlightedValue"]
            }, { actions: ["highlightPrevItem"] }],
            "INPUT.CHANGE": [{
              guard: "autoComplete",
              target: "suggesting",
              actions: ["setInputValue", "scrollContentToTop"]
            }, {
              target: "suggesting",
              actions: [
                "clearHighlightedValue",
                "setInputValue",
                "scrollContentToTop"
              ]
            }],
            "ITEM.POINTER_MOVE": { actions: ["setHighlightedValue"] },
            "ITEM.POINTER_LEAVE": { actions: ["clearHighlightedValue"] },
            "LAYER.ESCAPE": [
              {
                guard: and("isOpenControlled", "autoComplete"),
                actions: ["syncInputValue", "invokeOnClose"]
              },
              {
                guard: "autoComplete",
                target: "closed.focused",
                actions: ["syncInputValue", "invokeOnClose"]
              },
              {
                guard: "isOpenControlled",
                actions: ["invokeOnClose"]
              },
              {
                target: "closed.focused",
                actions: ["invokeOnClose", "setFinalFocus"]
              }
            ]
          } },
          suggesting: {
            exit: ["cancelResultsAnnouncement"],
            on: {
              CHILDREN_CHANGE: [
                {
                  guard: and("isHighlightedItemRemoved", "hasCollectionItems", "autoHighlight"),
                  actions: ["clearHighlightedValue", "highlightFirstItem"]
                },
                {
                  guard: "isHighlightedItemRemoved",
                  actions: ["clearHighlightedValue"]
                },
                {
                  guard: "autoHighlight",
                  actions: ["highlightFirstItem"]
                }
              ],
              "INPUT.ARROW_DOWN": {
                target: "interacting",
                actions: ["highlightNextItem"]
              },
              "INPUT.ARROW_UP": {
                target: "interacting",
                actions: ["highlightPrevItem"]
              },
              "INPUT.HOME": {
                target: "interacting",
                actions: ["highlightFirstItem"]
              },
              "INPUT.END": {
                target: "interacting",
                actions: ["highlightLastItem"]
              },
              "INPUT.CHANGE": { actions: ["setInputValue", "scrollContentToTop"] },
              "LAYER.ESCAPE": [{
                guard: "isOpenControlled",
                actions: ["invokeOnClose"]
              }, {
                target: "closed.focused",
                actions: ["invokeOnClose"]
              }],
              "ITEM.POINTER_MOVE": {
                target: "interacting",
                actions: ["setHighlightedValue"]
              },
              "ITEM.POINTER_LEAVE": { actions: ["clearHighlightedValue"] }
            }
          }
        }
      }
    },
    implementations: {
      guards: {
        isInputValueEmpty: ({ computed }) => computed("isInputValueEmpty"),
        autoComplete: ({ computed, prop }) => computed("autoComplete") && !prop("multiple"),
        autoHighlight: ({ computed }) => computed("autoHighlight"),
        isFirstItemHighlighted: ({ prop, context }) => prop("collection").firstValue === context.get("highlightedValue"),
        isLastItemHighlighted: ({ prop, context }) => prop("collection").lastValue === context.get("highlightedValue"),
        isCustomValue: ({ computed }) => computed("isCustomValue"),
        allowCustomValue: ({ prop }) => !!prop("allowCustomValue"),
        hasHighlightedItem: ({ context }) => context.get("highlightedValue") != null,
        closeOnSelect: ({ prop }) => !!prop("closeOnSelect"),
        isOpenControlled: ({ prop }) => prop("open") != null,
        openOnChange: ({ prop, context }) => {
          const openOnChange = prop("openOnChange");
          if (isBoolean(openOnChange)) return openOnChange;
          return !!openOnChange?.({ inputValue: context.get("inputValue") });
        },
        restoreFocus: ({ event }) => {
          const restoreFocus = event.restoreFocus ?? event.previousEvent?.restoreFocus;
          return restoreFocus == null ? true : !!restoreFocus;
        },
        isChangeEvent: ({ event }) => event.previousEvent?.type === "INPUT.CHANGE",
        autoFocus: ({ prop }) => !!prop("autoFocus"),
        isHighlightedItemRemoved: ({ prop, context }) => !prop("collection").has(context.get("highlightedValue")),
        hasCollectionItems: ({ prop }) => prop("collection").size > 0
      },
      effects: {
        trackRenderedElements({ context, scope }) {
          return trackRenderedParts({
            getContainerEl: () => getRootEl(scope),
            getRootNode: () => scope.getRootNode(),
            parts: { label: () => getLabelEl(scope) },
            onChange: (rendered) => context.set("rendered", rendered)
          });
        },
        trackFocusVisible({ scope }) {
          return trackFocusVisible({ root: scope.getRootNode?.() });
        },
        trackDismissableLayer({ send, prop, scope }) {
          if (prop("disableLayer")) return;
          const contentEl = () => getContentEl2(scope);
          return trackDismissableElement(contentEl, {
            type: "listbox",
            defer: true,
            getRootNode: scope.getRootNode,
            layerStyleTargets: [() => getPositionerEl2(scope)],
            exclude: () => [
              getInputEl(scope),
              getTriggerEl2(scope),
              getClearTriggerEl(scope)
            ],
            onFocusOutside: prop("onFocusOutside"),
            onPointerDownOutside: prop("onPointerDownOutside"),
            onInteractOutside: prop("onInteractOutside"),
            onEscapeKeyDown(event) {
              event.preventDefault();
              event.stopPropagation();
              send({
                type: "LAYER.ESCAPE",
                src: "escape-key"
              });
            },
            onDismiss() {
              send({
                type: "LAYER.INTERACT_OUTSIDE",
                src: "interact-outside",
                restoreFocus: false
              });
            }
          });
        },
        trackLiveRegion({ refs, scope }) {
          const root = () => getRootEl(scope);
          const liveRegion = createLiveRegion({
            level: "assertive",
            document: scope.getDoc(),
            root
          });
          const resultsRegion = createLiveRegion({
            level: "polite",
            document: scope.getDoc(),
            root
          });
          refs.set("liveRegion", liveRegion);
          refs.set("resultsRegion", resultsRegion);
          return () => {
            liveRegion.destroy();
            resultsRegion.destroy();
            refs.set("liveRegion", null);
            refs.set("resultsRegion", null);
          };
        },
        trackPlacement({ context, prop, scope }) {
          const anchorEl = () => getControlEl(scope) || getTriggerEl2(scope);
          const positionerEl = () => getPositionerEl2(scope);
          context.set("currentPlacement", prop("positioning").placement);
          return getPlacement(anchorEl, positionerEl, {
            ...prop("positioning"),
            defer: true,
            onComplete(data) {
              context.set("currentPlacement", data.placement);
            }
          });
        },
        scrollToHighlightedItem({ context, prop, scope }) {
          const inputEl = getInputEl(scope);
          let cleanups = [];
          const exec = (immediate) => {
            if (getInteractionModality() === "pointer") return;
            const highlightedValue = context.get("highlightedValue");
            if (!highlightedValue) return;
            const contentEl = getContentEl2(scope);
            const scrollToIndexFn = prop("scrollToIndexFn");
            if (scrollToIndexFn) {
              scrollToIndexFn({
                index: prop("collection").indexOf(highlightedValue),
                immediate,
                getElement: () => getItemEl(scope, highlightedValue)
              });
              return;
            }
            const itemEl = getItemEl(scope, highlightedValue);
            const raf_cleanup = raf(() => {
              scrollToNearest(itemEl, { rootEl: contentEl });
            });
            cleanups.push(raf_cleanup);
          };
          const rafCleanup = raf(() => {
            resetContentScroll({
              prop,
              scope
            });
            setInteractionModality("virtual");
            exec(true);
          });
          cleanups.push(rafCleanup);
          const observerCleanup = observeAttributes(inputEl, {
            attributes: ["aria-activedescendant"],
            callback: () => exec(false)
          });
          cleanups.push(observerCleanup);
          return () => {
            cleanups.forEach((cleanup) => cleanup());
          };
        }
      },
      actions: {
        reposition({ context, prop, scope, event }) {
          const controlEl = () => getControlEl(scope);
          const positionerEl = () => getPositionerEl2(scope);
          getPlacement(controlEl, positionerEl, {
            ...prop("positioning"),
            ...event.options,
            defer: true,
            listeners: false,
            onComplete(data) {
              context.set("currentPlacement", data.placement);
            }
          });
        },
        setHighlightedValue({ context, event }) {
          if (event.value == null) return;
          context.set("highlightedValue", event.value);
        },
        clearHighlightedValue({ context }) {
          context.set("highlightedValue", null);
        },
        selectHighlightedItem(params) {
          const { context, event, prop } = params;
          const collection2 = prop("collection");
          const highlightedValue = context.get("highlightedValue");
          if (!highlightedValue || !collection2.has(highlightedValue)) return;
          const nextValue = prop("multiple") ? addOrRemove(context.get("value"), highlightedValue) : [highlightedValue];
          prop("onSelect")?.({
            value: nextValue,
            itemValue: highlightedValue,
            modifiers: getModifierKeys(event.modifiers)
          });
          context.set("value", nextValue);
          const inputValue = match(prop("selectionBehavior"), {
            preserve: context.get("inputValue"),
            replace: collection2.stringifyMany(nextValue),
            clear: ""
          });
          context.set("inputValue", inputValue);
        },
        scrollToHighlightedItem({ context, prop, scope }) {
          nextTick(() => {
            const highlightedValue = context.get("highlightedValue");
            if (highlightedValue == null) return;
            const itemEl = getItemEl(scope, highlightedValue);
            const contentEl = getContentEl2(scope);
            const scrollToIndexFn = prop("scrollToIndexFn");
            if (scrollToIndexFn) {
              scrollToIndexFn({
                index: prop("collection").indexOf(highlightedValue),
                immediate: true,
                getElement: () => getItemEl(scope, highlightedValue)
              });
              return;
            }
            scrollToNearest(itemEl, { rootEl: contentEl });
          });
        },
        selectItem(params) {
          const { context, event, flush, prop } = params;
          if (event.value == null) return;
          flush(() => {
            const nextValue = prop("multiple") ? addOrRemove(context.get("value"), event.value) : [event.value];
            prop("onSelect")?.({
              value: nextValue,
              itemValue: event.value,
              modifiers: getModifierKeys(event.modifiers)
            });
            context.set("value", nextValue);
            const inputValue = match(prop("selectionBehavior"), {
              preserve: context.get("inputValue"),
              replace: prop("collection").stringifyMany(nextValue),
              clear: ""
            });
            context.set("inputValue", inputValue);
          });
        },
        clearItem(params) {
          const { context, event, flush, prop } = params;
          if (event.value == null) return;
          flush(() => {
            const nextValue = remove(context.get("value"), event.value);
            context.set("value", nextValue);
            const inputValue = match(prop("selectionBehavior"), {
              preserve: context.get("inputValue"),
              replace: prop("collection").stringifyMany(nextValue),
              clear: ""
            });
            context.set("inputValue", inputValue);
          });
        },
        setInitialFocus({ scope, refs }) {
          refs.get("initialFocusFrame").request(() => {
            focusInputEl(scope);
          });
        },
        cancelInitialFocus({ refs }) {
          refs.get("initialFocusFrame").cancel();
        },
        setFinalFocus({ scope, refs }) {
          refs.get("finalFocusFrame").request(() => {
            if (getTriggerEl2(scope)?.dataset.focusable == null) focusInputEl(scope);
            else focusTriggerEl(scope);
          });
        },
        cancelFinalFocus({ refs }) {
          refs.get("finalFocusFrame").cancel();
        },
        cancelHighlightFrame({ refs }) {
          refs.get("highlightFrame").cancel();
        },
        syncInputValue({ context, scope, event }) {
          const inputEl = getInputEl(scope);
          if (!inputEl) return;
          inputEl.value = context.get("inputValue");
          queueMicrotask(() => {
            if (event.current().type === "INPUT.CHANGE") return;
            setCaretToEnd(inputEl);
          });
        },
        setInputValue({ context, event }) {
          context.set("inputValue", event.value);
        },
        clearInputValue({ context }) {
          context.set("inputValue", "");
        },
        revertInputValue({ context, prop, computed }) {
          const selectionBehavior = prop("selectionBehavior");
          const inputValue = match(selectionBehavior, {
            replace: computed("hasSelectedItems") ? computed("valueAsString") : "",
            preserve: context.get("inputValue"),
            clear: ""
          });
          context.set("inputValue", inputValue);
        },
        setValue(params) {
          const { context, flush, event, prop } = params;
          flush(() => {
            context.set("value", event.value);
            const inputValue = match(prop("selectionBehavior"), {
              preserve: context.get("inputValue"),
              replace: prop("collection").stringifyMany(event.value),
              clear: ""
            });
            context.set("inputValue", inputValue);
          });
        },
        clearSelectedItems(params) {
          const { context, flush, prop } = params;
          flush(() => {
            context.set("value", []);
            const inputValue = match(prop("selectionBehavior"), {
              preserve: context.get("inputValue"),
              replace: prop("collection").stringifyMany([]),
              clear: ""
            });
            context.set("inputValue", inputValue);
          });
        },
        scrollContentToTop({ prop, scope }) {
          resetContentScroll({
            prop,
            scope
          });
        },
        invokeOnOpen({ prop, event, context }) {
          const reason = getOpenChangeReason(event);
          prop("onOpenChange")?.({
            open: true,
            reason,
            value: context.get("value")
          });
        },
        invokeOnClose({ prop, event, context }) {
          const reason = getOpenChangeReason(event);
          prop("onOpenChange")?.({
            open: false,
            reason,
            value: context.get("value")
          });
        },
        highlightFirstItem({ context, prop, scope, refs }) {
          const fn = () => {
            const value = prop("collection").firstValue;
            if (value) context.set("highlightedValue", value);
          };
          if (getContentEl2(scope)) queueMicrotask(fn);
          else refs.get("highlightFrame").request(fn);
        },
        highlightFirstItemIfNeeded({ computed, action }) {
          if (!computed("autoHighlight")) return;
          action(["highlightFirstItem"]);
        },
        highlightLastItem({ context, prop, scope, refs }) {
          const fn = () => {
            const value = prop("collection").lastValue;
            if (value) context.set("highlightedValue", value);
          };
          if (getContentEl2(scope)) queueMicrotask(fn);
          else refs.get("highlightFrame").request(fn);
        },
        highlightNextItem({ context, prop }) {
          let value = null;
          const highlightedValue = context.get("highlightedValue");
          const collection2 = prop("collection");
          if (highlightedValue) {
            value = collection2.getNextValue(highlightedValue);
            if (!value && prop("loopFocus")) value = collection2.firstValue;
          } else value = collection2.firstValue;
          if (value) context.set("highlightedValue", value);
        },
        highlightPrevItem({ context, prop }) {
          let value = null;
          const highlightedValue = context.get("highlightedValue");
          const collection2 = prop("collection");
          if (highlightedValue) {
            value = collection2.getPreviousValue(highlightedValue);
            if (!value && prop("loopFocus")) value = collection2.lastValue;
          } else value = collection2.lastValue;
          if (value) context.set("highlightedValue", value);
        },
        highlightFirstSelectedItem({ context, prop, refs }) {
          refs.get("highlightFrame").request(() => {
            const [value] = prop("collection").sort(context.get("value"));
            if (value) context.set("highlightedValue", value);
          });
        },
        highlightFirstOrSelectedItem({ context, prop, computed, refs }) {
          refs.get("highlightFrame").request(() => {
            let value = null;
            if (computed("hasSelectedItems")) value = prop("collection").sort(context.get("value"))[0];
            else value = prop("collection").firstValue;
            if (value) context.set("highlightedValue", value);
          });
        },
        highlightLastOrSelectedItem({ context, prop, computed, refs }) {
          refs.get("highlightFrame").request(() => {
            const collection2 = prop("collection");
            let value = null;
            if (computed("hasSelectedItems")) value = collection2.sort(context.get("value"))[0];
            else value = collection2.lastValue;
            if (value) context.set("highlightedValue", value);
          });
        },
        autofillInputValue({ context, computed, prop, event, scope }) {
          const inputEl = getInputEl(scope);
          const collection2 = prop("collection");
          if (!computed("autoComplete") || !inputEl || !event.keypress) return;
          const valueText = collection2.stringify(context.get("highlightedValue"));
          raf(() => {
            inputEl.value = valueText || context.get("inputValue");
          });
        },
        syncSelectedItems(params) {
          queueMicrotask(() => {
            const { context, prop } = params;
            const collection2 = prop("collection");
            const value = context.get("value");
            const selectedItemMap = context.get("selectedItemMap");
            const next2 = deriveSelectionState({
              values: value,
              collection: collection2,
              selectedItemMap
            });
            context.set("selectedItemMap", next2.nextSelectedItemMap);
            const inputValue = match(prop("selectionBehavior"), {
              preserve: context.get("inputValue"),
              replace: collection2.stringifyMany(value),
              clear: ""
            });
            context.set("inputValue", inputValue);
          });
        },
        syncHighlightedItem({ context, prop }) {
          const item = prop("collection").find(context.get("highlightedValue"));
          context.set("highlightedItem", item);
        },
        announceHighlightedItem({ context, prop, refs }) {
          if (!isApple()) return;
          const value = context.get("highlightedValue");
          const optionText = value ? prop("collection").stringifyItem(prop("collection").find(value)) : null;
          if (!optionText) return;
          const isSelected = value ? context.get("value").includes(value) : false;
          const message = mergeWithDefault(defaultTranslations, prop("translations")).highlightedItem({
            label: optionText,
            selected: isSelected
          });
          if (message) refs.get("liveRegion")?.announce(message);
        },
        announceResults({ refs, prop }) {
          refs.get("resultsRegion")?.announce(getResultsMessage(prop), RESULTS_ANNOUNCEMENT_DELAY);
        },
        cancelResultsAnnouncement({ refs }) {
          refs.get("resultsRegion")?.cancel();
        },
        toggleVisibility({ event, send, prop }) {
          send({
            type: prop("open") ? "CONTROLLED.OPEN" : "CONTROLLED.CLOSE",
            previousEvent: event
          });
        }
      }
    }
  });
  function getOpenChangeReason(event) {
    return (event.previousEvent || event).src;
  }
  function getResultsMessage(prop) {
    const translations = mergeWithDefault(defaultTranslations, prop("translations"));
    if (prop("loading")) return translations.loading;
    const count = prop("collection").size;
    return count === 0 ? translations.noResults : translations.resultsCount(count);
  }
  function resetContentScroll({ prop, scope }) {
    const scrollToIndexFn = prop("scrollToIndexFn");
    if (scrollToIndexFn) {
      const firstValue = prop("collection").firstValue;
      scrollToIndexFn({
        index: 0,
        immediate: true,
        getElement: () => getItemEl(scope, firstValue)
      });
    } else {
      const contentEl = getContentEl2(scope);
      if (contentEl) contentEl.scrollTop = 0;
    }
  }

  // node_modules/@zag-js/date-picker/dist/date-picker.anatomy.mjs
  var anatomy3 = createAnatomy("date-picker").parts("clearTrigger", "content", "control", "input", "label", "monthSelect", "nextTrigger", "positioner", "presetTrigger", "prevTrigger", "rangeText", "root", "table", "tableBody", "tableCell", "tableCellTrigger", "tableHead", "tableHeader", "tableRow", "trigger", "view", "viewControl", "viewTrigger", "yearSelect");
  var parts3 = anatomy3.build();

  // node_modules/@internationalized/date/dist/private/utils.mjs
  function $09ec6a572d60460f$export$842a2cf37af977e1(amount, numerator) {
    return amount - numerator * Math.floor(amount / numerator);
  }

  // node_modules/@internationalized/date/dist/private/calendars/GregorianCalendar.mjs
  var $93635573935797de$var$EPOCH = 1721426;
  function $93635573935797de$export$f297eb839006d339(era, year, month, day) {
    year = $93635573935797de$export$c36e0ecb2d4fa69d(era, year);
    let y1 = year - 1;
    let monthOffset = -2;
    if (month <= 2) monthOffset = 0;
    else if ($93635573935797de$export$553d7fa8e3805fc0(year)) monthOffset = -1;
    return $93635573935797de$var$EPOCH - 1 + 365 * y1 + Math.floor(y1 / 4) - Math.floor(y1 / 100) + Math.floor(y1 / 400) + Math.floor((367 * month - 362) / 12 + monthOffset + day);
  }
  function $93635573935797de$export$553d7fa8e3805fc0(year) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  }
  function $93635573935797de$export$c36e0ecb2d4fa69d(era, year) {
    return era === "BC" ? 1 - year : year;
  }
  function $93635573935797de$export$4475b7e617eb123c(year) {
    let era = "AD";
    if (year <= 0) {
      era = "BC";
      year = 1 - year;
    }
    return [
      era,
      year
    ];
  }
  var $93635573935797de$var$daysInMonth = {
    standard: [
      31,
      28,
      31,
      30,
      31,
      30,
      31,
      31,
      30,
      31,
      30,
      31
    ],
    leapyear: [
      31,
      29,
      31,
      30,
      31,
      30,
      31,
      31,
      30,
      31,
      30,
      31
    ]
  };
  var $93635573935797de$export$80ee6245ec4f29ec = class {
    fromJulianDay(jd) {
      let jd0 = jd;
      let depoch = jd0 - $93635573935797de$var$EPOCH;
      let quadricent = Math.floor(depoch / 146097);
      let dqc = (0, $09ec6a572d60460f$export$842a2cf37af977e1)(depoch, 146097);
      let cent = Math.floor(dqc / 36524);
      let dcent = (0, $09ec6a572d60460f$export$842a2cf37af977e1)(dqc, 36524);
      let quad = Math.floor(dcent / 1461);
      let dquad = (0, $09ec6a572d60460f$export$842a2cf37af977e1)(dcent, 1461);
      let yindex = Math.floor(dquad / 365);
      let extendedYear = quadricent * 400 + cent * 100 + quad * 4 + yindex + (cent !== 4 && yindex !== 4 ? 1 : 0);
      let [era, year] = $93635573935797de$export$4475b7e617eb123c(extendedYear);
      let yearDay = jd0 - $93635573935797de$export$f297eb839006d339(era, year, 1, 1);
      let leapAdj = 2;
      if (jd0 < $93635573935797de$export$f297eb839006d339(era, year, 3, 1)) leapAdj = 0;
      else if ($93635573935797de$export$553d7fa8e3805fc0(year)) leapAdj = 1;
      let month = Math.floor(((yearDay + leapAdj) * 12 + 373) / 367);
      let day = jd0 - $93635573935797de$export$f297eb839006d339(era, year, month, 1) + 1;
      return new (0, $2aaf608024c21ca1$export$99faa760c7908e4f)(era, year, month, day);
    }
    toJulianDay(date) {
      return $93635573935797de$export$f297eb839006d339(date.era, date.year, date.month, date.day);
    }
    getDaysInMonth(date) {
      return $93635573935797de$var$daysInMonth[$93635573935797de$export$553d7fa8e3805fc0(date.year) ? "leapyear" : "standard"][date.month - 1];
    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    getMonthsInYear(date) {
      return 12;
    }
    getDaysInYear(date) {
      return $93635573935797de$export$553d7fa8e3805fc0(date.year) ? 366 : 365;
    }
    getMaximumMonthsInYear() {
      return 12;
    }
    getMaximumDaysInMonth() {
      return 31;
    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    getYearsInEra(date) {
      return 9999;
    }
    getEras() {
      return [
        "BC",
        "AD"
      ];
    }
    isInverseEra(date) {
      return date.era === "BC";
    }
    balanceDate(date) {
      if (date.year <= 0) {
        date.era = date.era === "BC" ? "AD" : "BC";
        date.year = 1 - date.year;
      }
    }
    constructor() {
      this.identifier = "gregory";
    }
  };

  // node_modules/@internationalized/date/dist/private/weekStartData.mjs
  var $d2ca8165c9aa885a$export$7a5acbd77d414bd9 = {
    "001": 1,
    AD: 1,
    AE: 6,
    AF: 6,
    AI: 1,
    AL: 1,
    AM: 1,
    AN: 1,
    AR: 1,
    AT: 1,
    AU: 1,
    AX: 1,
    AZ: 1,
    BA: 1,
    BE: 1,
    BG: 1,
    BH: 6,
    BM: 1,
    BN: 1,
    BY: 1,
    CH: 1,
    CL: 1,
    CM: 1,
    CN: 1,
    CR: 1,
    CY: 1,
    CZ: 1,
    DE: 1,
    DJ: 6,
    DK: 1,
    DZ: 6,
    EC: 1,
    EE: 1,
    EG: 6,
    ES: 1,
    FI: 1,
    FJ: 1,
    FO: 1,
    FR: 1,
    GB: 1,
    GE: 1,
    GF: 1,
    GP: 1,
    GR: 1,
    HR: 1,
    HU: 1,
    IE: 1,
    IQ: 6,
    IR: 6,
    IS: 1,
    IT: 1,
    JO: 6,
    KG: 1,
    KW: 6,
    KZ: 1,
    LB: 1,
    LI: 1,
    LK: 1,
    LT: 1,
    LU: 1,
    LV: 1,
    LY: 6,
    MC: 1,
    MD: 1,
    ME: 1,
    MK: 1,
    MN: 1,
    MQ: 1,
    MV: 5,
    MY: 1,
    NL: 1,
    NO: 1,
    NZ: 1,
    OM: 6,
    PL: 1,
    QA: 6,
    RE: 1,
    RO: 1,
    RS: 1,
    RU: 1,
    SD: 6,
    SE: 1,
    SI: 1,
    SK: 1,
    SM: 1,
    SY: 6,
    TJ: 1,
    TM: 1,
    TR: 1,
    UA: 1,
    UY: 1,
    UZ: 1,
    VA: 1,
    VN: 1,
    XK: 1
  };

  // node_modules/@internationalized/date/dist/private/queries.mjs
  function $ad063034c8620db8$export$ea39ec197993aef0(a, b) {
    b = (0, $d07e34cce18680fd$export$b4a036af3fc0b032)(b, a.calendar);
    return a.era === b.era && a.year === b.year && a.month === b.month && a.day === b.day;
  }
  function $ad063034c8620db8$export$a18c89cbd24170ff(a, b) {
    b = (0, $d07e34cce18680fd$export$b4a036af3fc0b032)(b, a.calendar);
    a = $ad063034c8620db8$export$a5a3b454ada2268e(a);
    b = $ad063034c8620db8$export$a5a3b454ada2268e(b);
    return a.era === b.era && a.year === b.year && a.month === b.month;
  }
  function $ad063034c8620db8$export$5841f9eb9773f25f(a, b) {
    b = (0, $d07e34cce18680fd$export$b4a036af3fc0b032)(b, a.calendar);
    a = $ad063034c8620db8$export$f91e89d3d0406102(a);
    b = $ad063034c8620db8$export$f91e89d3d0406102(b);
    return a.era === b.era && a.year === b.year;
  }
  function $ad063034c8620db8$export$91b62ebf2ba703ee(a, b) {
    return $ad063034c8620db8$export$dbc69fd56b53d5e(a.calendar, b.calendar) && $ad063034c8620db8$export$ea39ec197993aef0(a, b);
  }
  function $ad063034c8620db8$export$5a8da0c44a3afdf2(a, b) {
    return $ad063034c8620db8$export$dbc69fd56b53d5e(a.calendar, b.calendar) && $ad063034c8620db8$export$a18c89cbd24170ff(a, b);
  }
  function $ad063034c8620db8$export$ea840f5a6dda8147(a, b) {
    return $ad063034c8620db8$export$dbc69fd56b53d5e(a.calendar, b.calendar) && $ad063034c8620db8$export$5841f9eb9773f25f(a, b);
  }
  function $ad063034c8620db8$export$dbc69fd56b53d5e(a, b) {
    return a.isEqual?.(b) ?? b.isEqual?.(a) ?? a.identifier === b.identifier;
  }
  function $ad063034c8620db8$export$629b0a497aa65267(date, timeZone) {
    return $ad063034c8620db8$export$ea39ec197993aef0(date, $ad063034c8620db8$export$d0bdf45af03a6ea3(timeZone));
  }
  var $ad063034c8620db8$var$DAY_MAP = {
    sun: 0,
    mon: 1,
    tue: 2,
    wed: 3,
    thu: 4,
    fri: 5,
    sat: 6
  };
  function $ad063034c8620db8$export$2061056d06d7cdf7(date, locale, firstDayOfWeek) {
    let julian = date.calendar.toJulianDay(date);
    let weekStart = firstDayOfWeek ? $ad063034c8620db8$var$DAY_MAP[firstDayOfWeek] : $ad063034c8620db8$var$getWeekStart(locale);
    let dayOfWeek = Math.ceil(julian + 1 - weekStart) % 7;
    if (dayOfWeek < 0) dayOfWeek += 7;
    return dayOfWeek;
  }
  function $ad063034c8620db8$export$461939dd4422153(timeZone) {
    return (0, $d07e34cce18680fd$export$1b96692a1ba042ac)(Date.now(), timeZone);
  }
  function $ad063034c8620db8$export$d0bdf45af03a6ea3(timeZone) {
    return (0, $d07e34cce18680fd$export$93522d1a439f3617)($ad063034c8620db8$export$461939dd4422153(timeZone));
  }
  function $ad063034c8620db8$export$68781ddf31c0090f(a, b) {
    return a.calendar.toJulianDay(a) - b.calendar.toJulianDay(b);
  }
  function $ad063034c8620db8$export$c19a80a9721b80f6(a, b) {
    return $ad063034c8620db8$var$timeToMs(a) - $ad063034c8620db8$var$timeToMs(b);
  }
  function $ad063034c8620db8$var$timeToMs(a) {
    return a.hour * 36e5 + a.minute * 6e4 + a.second * 1e3 + a.millisecond;
  }
  var $ad063034c8620db8$var$localTimeZone = null;
  var $ad063034c8620db8$var$localTimeZoneOverride = false;
  function $ad063034c8620db8$export$aa8b41735afcabd2() {
    if ($ad063034c8620db8$var$localTimeZone == null) $ad063034c8620db8$var$localTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return $ad063034c8620db8$var$localTimeZone;
  }
  function $ad063034c8620db8$export$6ab69b273755230b() {
    return $ad063034c8620db8$var$localTimeZoneOverride;
  }
  function $ad063034c8620db8$export$a5a3b454ada2268e(date) {
    return date.subtract({
      days: date.day - 1
    });
  }
  function $ad063034c8620db8$export$a2258d9c4118825c(date) {
    return date.add({
      days: date.calendar.getDaysInMonth(date) - date.day
    });
  }
  function $ad063034c8620db8$export$f91e89d3d0406102(date) {
    return $ad063034c8620db8$export$a5a3b454ada2268e(date.subtract({
      months: date.month - 1
    }));
  }
  function $ad063034c8620db8$export$8b7aa55c66d5569e(date) {
    return $ad063034c8620db8$export$a2258d9c4118825c(date.add({
      months: date.calendar.getMonthsInYear(date) - date.month
    }));
  }
  function $ad063034c8620db8$export$42c81a444fbfb5d4(date, locale, firstDayOfWeek) {
    let dayOfWeek = $ad063034c8620db8$export$2061056d06d7cdf7(date, locale, firstDayOfWeek);
    return date.subtract({
      days: dayOfWeek
    });
  }
  var $ad063034c8620db8$var$cachedRegions = /* @__PURE__ */ new Map();
  var $ad063034c8620db8$var$cachedWeekInfo = /* @__PURE__ */ new Map();
  function $ad063034c8620db8$var$getRegion(locale) {
    if (Intl.Locale) {
      let region = $ad063034c8620db8$var$cachedRegions.get(locale);
      if (!region) {
        region = new Intl.Locale(locale).maximize().region;
        if (region) $ad063034c8620db8$var$cachedRegions.set(locale, region);
      }
      return region;
    }
    let part2 = locale.split("-")[1];
    return part2 === "u" ? void 0 : part2;
  }
  function $ad063034c8620db8$var$getWeekStart(locale) {
    let weekInfo = $ad063034c8620db8$var$cachedWeekInfo.get(locale);
    if (!weekInfo) {
      if (Intl.Locale) {
        let localeInst = new Intl.Locale(locale);
        if ("getWeekInfo" in localeInst) {
          weekInfo = localeInst.getWeekInfo();
          if (weekInfo) {
            $ad063034c8620db8$var$cachedWeekInfo.set(locale, weekInfo);
            return weekInfo.firstDay;
          }
        }
      }
      let region = $ad063034c8620db8$var$getRegion(locale);
      if (locale.includes("-fw-")) {
        let day = locale.split("-fw-")[1].split("-")[0];
        if (day === "mon") weekInfo = {
          firstDay: 1
        };
        else if (day === "tue") weekInfo = {
          firstDay: 2
        };
        else if (day === "wed") weekInfo = {
          firstDay: 3
        };
        else if (day === "thu") weekInfo = {
          firstDay: 4
        };
        else if (day === "fri") weekInfo = {
          firstDay: 5
        };
        else if (day === "sat") weekInfo = {
          firstDay: 6
        };
        else weekInfo = {
          firstDay: 0
        };
      } else if (locale.includes("-ca-iso8601")) weekInfo = {
        firstDay: 1
      };
      else weekInfo = {
        firstDay: region ? (0, $d2ca8165c9aa885a$export$7a5acbd77d414bd9)[region] || 0 : 0
      };
      $ad063034c8620db8$var$cachedWeekInfo.set(locale, weekInfo);
    }
    return weekInfo.firstDay;
  }
  function $ad063034c8620db8$export$ccc1b2479e7dd654(date, locale, firstDayOfWeek) {
    let days = date.calendar.getDaysInMonth(date);
    return Math.ceil(($ad063034c8620db8$export$2061056d06d7cdf7($ad063034c8620db8$export$a5a3b454ada2268e(date), locale, firstDayOfWeek) + days) / 7);
  }
  function $ad063034c8620db8$export$5c333a116e949cdd(a, b) {
    if (a && b) return a.compare(b) <= 0 ? a : b;
    return a || b;
  }
  function $ad063034c8620db8$export$a75f2bff57811055(a, b) {
    if (a && b) return a.compare(b) >= 0 ? a : b;
    return a || b;
  }
  var $ad063034c8620db8$var$WEEKEND_DATA = {
    AF: [
      4,
      5
    ],
    AE: [
      5,
      6
    ],
    BH: [
      5,
      6
    ],
    DZ: [
      5,
      6
    ],
    EG: [
      5,
      6
    ],
    IL: [
      5,
      6
    ],
    IQ: [
      5,
      6
    ],
    IR: [
      5,
      5
    ],
    JO: [
      5,
      6
    ],
    KW: [
      5,
      6
    ],
    LY: [
      5,
      6
    ],
    OM: [
      5,
      6
    ],
    QA: [
      5,
      6
    ],
    SA: [
      5,
      6
    ],
    SD: [
      5,
      6
    ],
    SY: [
      5,
      6
    ],
    YE: [
      5,
      6
    ]
  };
  function $ad063034c8620db8$export$618d60ea299da42(date, locale) {
    let julian = date.calendar.toJulianDay(date);
    let dayOfWeek = Math.ceil(julian + 1) % 7;
    if (dayOfWeek < 0) dayOfWeek += 7;
    let region = $ad063034c8620db8$var$getRegion(locale);
    let [start, end] = $ad063034c8620db8$var$WEEKEND_DATA[region] || [
      6,
      0
    ];
    return dayOfWeek === start || dayOfWeek === end;
  }

  // node_modules/@internationalized/date/dist/private/conversion.mjs
  function $d07e34cce18680fd$export$bd4fb2bc8bb06fb(date) {
    date = $d07e34cce18680fd$export$b4a036af3fc0b032(date, new (0, $93635573935797de$export$80ee6245ec4f29ec)());
    let year = (0, $93635573935797de$export$c36e0ecb2d4fa69d)(date.era, date.year);
    return $d07e34cce18680fd$var$epochFromParts(year, date.month, date.day, date.hour, date.minute, date.second, date.millisecond);
  }
  function $d07e34cce18680fd$var$epochFromParts(year, month, day, hour, minute, second, millisecond) {
    let date = /* @__PURE__ */ new Date();
    date.setUTCHours(hour, minute, second, millisecond);
    date.setUTCFullYear(year, month - 1, day);
    return date.getTime();
  }
  function $d07e34cce18680fd$export$59c99f3515d3493f(ms, timeZone) {
    if (timeZone === "UTC") return 0;
    if (ms > 0 && timeZone === (0, $ad063034c8620db8$export$aa8b41735afcabd2)() && !(0, $ad063034c8620db8$export$6ab69b273755230b)()) return new Date(ms).getTimezoneOffset() * -6e4;
    let { year, month, day, hour, minute, second } = $d07e34cce18680fd$var$getTimeZoneParts(ms, timeZone);
    let utc = $d07e34cce18680fd$var$epochFromParts(year, month, day, hour, minute, second, 0);
    return utc - Math.floor(ms / 1e3) * 1e3;
  }
  var $d07e34cce18680fd$var$formattersByTimeZone = /* @__PURE__ */ new Map();
  function $d07e34cce18680fd$var$getTimeZoneParts(ms, timeZone) {
    let formatter = $d07e34cce18680fd$var$formattersByTimeZone.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour12: false,
        era: "short",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric"
      });
      $d07e34cce18680fd$var$formattersByTimeZone.set(timeZone, formatter);
    }
    let parts4 = formatter.formatToParts(new Date(ms));
    let namedParts = {};
    for (let part2 of parts4) if (part2.type !== "literal") namedParts[part2.type] = part2.value;
    return {
      // Firefox returns B instead of BC... https://bugzilla.mozilla.org/show_bug.cgi?id=1752253
      year: namedParts.era === "BC" || namedParts.era === "B" ? -namedParts.year + 1 : +namedParts.year,
      month: +namedParts.month,
      day: +namedParts.day,
      hour: namedParts.hour === "24" ? 0 : +namedParts.hour,
      minute: +namedParts.minute,
      second: +namedParts.second
    };
  }
  var $d07e34cce18680fd$var$DAYMILLIS = 864e5;
  function $d07e34cce18680fd$var$getValidWallTimes(date, timeZone, earlier, later) {
    let found = earlier === later ? [
      earlier
    ] : [
      earlier,
      later
    ];
    return found.filter((absolute) => $d07e34cce18680fd$var$isValidWallTime(date, timeZone, absolute));
  }
  function $d07e34cce18680fd$var$isValidWallTime(date, timeZone, absolute) {
    let parts4 = $d07e34cce18680fd$var$getTimeZoneParts(absolute, timeZone);
    return date.year === parts4.year && date.month === parts4.month && date.day === parts4.day && date.hour === parts4.hour && date.minute === parts4.minute && date.second === parts4.second;
  }
  function $d07e34cce18680fd$export$5107c82f94518f5c(date, timeZone, disambiguation = "compatible") {
    let dateTime = $d07e34cce18680fd$export$b21e0b124e224484(date);
    if (timeZone === "UTC") return $d07e34cce18680fd$export$bd4fb2bc8bb06fb(dateTime);
    if (timeZone === (0, $ad063034c8620db8$export$aa8b41735afcabd2)() && disambiguation === "compatible" && !(0, $ad063034c8620db8$export$6ab69b273755230b)()) {
      dateTime = $d07e34cce18680fd$export$b4a036af3fc0b032(dateTime, new (0, $93635573935797de$export$80ee6245ec4f29ec)());
      let date2 = /* @__PURE__ */ new Date();
      let year = (0, $93635573935797de$export$c36e0ecb2d4fa69d)(dateTime.era, dateTime.year);
      date2.setFullYear(year, dateTime.month - 1, dateTime.day);
      date2.setHours(dateTime.hour, dateTime.minute, dateTime.second, dateTime.millisecond);
      return date2.getTime();
    }
    let ms = $d07e34cce18680fd$export$bd4fb2bc8bb06fb(dateTime);
    let offsetBefore = $d07e34cce18680fd$export$59c99f3515d3493f(ms - $d07e34cce18680fd$var$DAYMILLIS, timeZone);
    let offsetAfter = $d07e34cce18680fd$export$59c99f3515d3493f(ms + $d07e34cce18680fd$var$DAYMILLIS, timeZone);
    let valid = $d07e34cce18680fd$var$getValidWallTimes(dateTime, timeZone, ms - offsetBefore, ms - offsetAfter);
    if (valid.length === 1) return valid[0];
    if (valid.length > 1) switch (disambiguation) {
      // 'compatible' means 'earlier' for "fall back" transitions
      case "compatible":
      case "earlier":
        return valid[0];
      case "later":
        return valid[valid.length - 1];
      case "reject":
        throw new RangeError("Multiple possible absolute times found");
    }
    switch (disambiguation) {
      case "earlier":
        return Math.min(ms - offsetBefore, ms - offsetAfter);
      // 'compatible' means 'later' for "spring forward" transitions
      case "compatible":
      case "later":
        return Math.max(ms - offsetBefore, ms - offsetAfter);
      case "reject":
        throw new RangeError("No such absolute time found");
    }
  }
  function $d07e34cce18680fd$export$e67a095c620b86fe(dateTime, timeZone, disambiguation = "compatible") {
    return new Date($d07e34cce18680fd$export$5107c82f94518f5c(dateTime, timeZone, disambiguation));
  }
  function $d07e34cce18680fd$export$1b96692a1ba042ac(ms, timeZone) {
    let offset3 = $d07e34cce18680fd$export$59c99f3515d3493f(ms, timeZone);
    let date = new Date(ms + offset3);
    let year = date.getUTCFullYear();
    let month = date.getUTCMonth() + 1;
    let day = date.getUTCDate();
    let hour = date.getUTCHours();
    let minute = date.getUTCMinutes();
    let second = date.getUTCSeconds();
    let millisecond = date.getUTCMilliseconds();
    return new (0, $2aaf608024c21ca1$export$d3b7288e7994edea)(year < 1 ? "BC" : "AD", year < 1 ? -year + 1 : year, month, day, timeZone, offset3, hour, minute, second, millisecond);
  }
  function $d07e34cce18680fd$export$93522d1a439f3617(dateTime) {
    return new (0, $2aaf608024c21ca1$export$99faa760c7908e4f)(dateTime.calendar, dateTime.era, dateTime.year, dateTime.month, dateTime.day);
  }
  function $d07e34cce18680fd$export$b21e0b124e224484(date, time) {
    let hour = 0, minute = 0, second = 0, millisecond = 0;
    if ("timeZone" in date) ({ hour, minute, second, millisecond } = date);
    else if ("hour" in date && !time) return date;
    if (time) ({ hour, minute, second, millisecond } = time);
    return new (0, $2aaf608024c21ca1$export$ca871e8dbb80966f)(date.calendar, date.era, date.year, date.month, date.day, hour, minute, second, millisecond);
  }
  function $d07e34cce18680fd$export$b4a036af3fc0b032(date, calendar) {
    if ((0, $ad063034c8620db8$export$dbc69fd56b53d5e)(date.calendar, calendar)) return date;
    let calendarDate = calendar.fromJulianDay(date.calendar.toJulianDay(date));
    let copy = date.copy();
    copy.calendar = calendar;
    copy.era = calendarDate.era;
    copy.year = calendarDate.year;
    copy.month = calendarDate.month;
    copy.day = calendarDate.day;
    (0, $435a2ceaa8778ed8$export$c4e2ecac49351ef2)(copy);
    return copy;
  }
  function $d07e34cce18680fd$export$84c95a83c799e074(date, timeZone, disambiguation) {
    if (date instanceof (0, $2aaf608024c21ca1$export$d3b7288e7994edea)) {
      if (date.timeZone === timeZone) return date;
      return $d07e34cce18680fd$export$538b00033cc11c75(date, timeZone);
    }
    let ms = $d07e34cce18680fd$export$5107c82f94518f5c(date, timeZone, disambiguation);
    return $d07e34cce18680fd$export$1b96692a1ba042ac(ms, timeZone);
  }
  function $d07e34cce18680fd$export$83aac07b4c37b25(date) {
    let ms = $d07e34cce18680fd$export$bd4fb2bc8bb06fb(date) - date.offset;
    return new Date(ms);
  }
  function $d07e34cce18680fd$export$538b00033cc11c75(date, timeZone) {
    let ms = $d07e34cce18680fd$export$bd4fb2bc8bb06fb(date) - date.offset;
    return $d07e34cce18680fd$export$b4a036af3fc0b032($d07e34cce18680fd$export$1b96692a1ba042ac(ms, timeZone), date.calendar);
  }

  // node_modules/@internationalized/date/dist/private/manipulation.mjs
  var $435a2ceaa8778ed8$var$ONE_HOUR = 36e5;
  function $435a2ceaa8778ed8$export$e16d8520af44a096(date, duration) {
    let mutableDate = date.copy();
    let days = "hour" in mutableDate ? $435a2ceaa8778ed8$var$addTimeFields(mutableDate, duration) : 0;
    $435a2ceaa8778ed8$var$addYears(mutableDate, duration.years || 0);
    if (mutableDate.calendar.balanceYearMonth) mutableDate.calendar.balanceYearMonth(mutableDate, date);
    mutableDate.month += duration.months || 0;
    $435a2ceaa8778ed8$var$balanceYearMonth(mutableDate);
    $435a2ceaa8778ed8$var$constrainMonthDay(mutableDate);
    mutableDate.day += (duration.weeks || 0) * 7;
    mutableDate.day += duration.days || 0;
    mutableDate.day += days;
    $435a2ceaa8778ed8$var$balanceDay(mutableDate);
    if (mutableDate.calendar.balanceDate) mutableDate.calendar.balanceDate(mutableDate);
    if (mutableDate.year < 1) {
      mutableDate.year = 1;
      mutableDate.month = 1;
      mutableDate.day = 1;
    }
    let maxYear = mutableDate.calendar.getYearsInEra(mutableDate);
    if (mutableDate.year > maxYear) {
      let isInverseEra = mutableDate.calendar.isInverseEra?.(mutableDate);
      mutableDate.year = maxYear;
      mutableDate.month = isInverseEra ? 1 : mutableDate.calendar.getMonthsInYear(mutableDate);
      mutableDate.day = isInverseEra ? 1 : mutableDate.calendar.getDaysInMonth(mutableDate);
    }
    if (mutableDate.month < 1) {
      mutableDate.month = 1;
      mutableDate.day = 1;
    }
    let maxMonth = mutableDate.calendar.getMonthsInYear(mutableDate);
    if (mutableDate.month > maxMonth) {
      mutableDate.month = maxMonth;
      mutableDate.day = mutableDate.calendar.getDaysInMonth(mutableDate);
    }
    mutableDate.day = Math.max(1, Math.min(mutableDate.calendar.getDaysInMonth(mutableDate), mutableDate.day));
    return mutableDate;
  }
  function $435a2ceaa8778ed8$var$addYears(date, years) {
    if (date.calendar.isInverseEra?.(date)) years = -years;
    date.year += years;
  }
  function $435a2ceaa8778ed8$var$balanceYearMonth(date) {
    while (date.month < 1) {
      $435a2ceaa8778ed8$var$addYears(date, -1);
      date.month += date.calendar.getMonthsInYear(date);
    }
    let monthsInYear = 0;
    while (date.month > (monthsInYear = date.calendar.getMonthsInYear(date))) {
      date.month -= monthsInYear;
      $435a2ceaa8778ed8$var$addYears(date, 1);
    }
  }
  function $435a2ceaa8778ed8$var$balanceDay(date) {
    while (date.day < 1) {
      date.month--;
      $435a2ceaa8778ed8$var$balanceYearMonth(date);
      date.day += date.calendar.getDaysInMonth(date);
    }
    while (date.day > date.calendar.getDaysInMonth(date)) {
      date.day -= date.calendar.getDaysInMonth(date);
      date.month++;
      $435a2ceaa8778ed8$var$balanceYearMonth(date);
    }
  }
  function $435a2ceaa8778ed8$var$constrainMonthDay(date) {
    date.month = Math.max(1, Math.min(date.calendar.getMonthsInYear(date), date.month));
    date.day = Math.max(1, Math.min(date.calendar.getDaysInMonth(date), date.day));
  }
  function $435a2ceaa8778ed8$export$c4e2ecac49351ef2(date) {
    if (date.calendar.constrainDate) date.calendar.constrainDate(date);
    date.year = Math.max(1, Math.min(date.calendar.getYearsInEra(date), date.year));
    $435a2ceaa8778ed8$var$constrainMonthDay(date);
  }
  function $435a2ceaa8778ed8$export$3e2544e88a25bff8(duration) {
    let inverseDuration = {};
    for (let key in duration) if (typeof duration[key] === "number") inverseDuration[key] = -duration[key];
    return inverseDuration;
  }
  function $435a2ceaa8778ed8$export$4e2d2ead65e5f7e3(date, duration) {
    return $435a2ceaa8778ed8$export$e16d8520af44a096(date, $435a2ceaa8778ed8$export$3e2544e88a25bff8(duration));
  }
  function $435a2ceaa8778ed8$export$adaa4cf7ef1b65be(date, fields) {
    let mutableDate = date.copy();
    if (fields.era != null) mutableDate.era = fields.era;
    if (fields.year != null) mutableDate.year = fields.year;
    if (fields.month != null) mutableDate.month = fields.month;
    if (fields.day != null) mutableDate.day = fields.day;
    $435a2ceaa8778ed8$export$c4e2ecac49351ef2(mutableDate);
    return mutableDate;
  }
  function $435a2ceaa8778ed8$export$e5d5e1c1822b6e56(value, fields) {
    let mutableValue = value.copy();
    if (fields.hour != null) mutableValue.hour = fields.hour;
    if (fields.minute != null) mutableValue.minute = fields.minute;
    if (fields.second != null) mutableValue.second = fields.second;
    if (fields.millisecond != null) mutableValue.millisecond = fields.millisecond;
    $435a2ceaa8778ed8$export$7555de1e070510cb(mutableValue);
    return mutableValue;
  }
  function $435a2ceaa8778ed8$var$balanceTime(time) {
    time.second += Math.floor(time.millisecond / 1e3);
    time.millisecond = $435a2ceaa8778ed8$var$nonNegativeMod(time.millisecond, 1e3);
    time.minute += Math.floor(time.second / 60);
    time.second = $435a2ceaa8778ed8$var$nonNegativeMod(time.second, 60);
    time.hour += Math.floor(time.minute / 60);
    time.minute = $435a2ceaa8778ed8$var$nonNegativeMod(time.minute, 60);
    let days = Math.floor(time.hour / 24);
    time.hour = $435a2ceaa8778ed8$var$nonNegativeMod(time.hour, 24);
    return days;
  }
  function $435a2ceaa8778ed8$export$7555de1e070510cb(time) {
    time.millisecond = Math.max(0, Math.min(time.millisecond, 999));
    time.second = Math.max(0, Math.min(time.second, 59));
    time.minute = Math.max(0, Math.min(time.minute, 59));
    time.hour = Math.max(0, Math.min(time.hour, 23));
  }
  function $435a2ceaa8778ed8$var$nonNegativeMod(a, b) {
    let result = a % b;
    if (result < 0) result += b;
    return result;
  }
  function $435a2ceaa8778ed8$var$addTimeFields(time, duration) {
    time.hour += duration.hours || 0;
    time.minute += duration.minutes || 0;
    time.second += duration.seconds || 0;
    time.millisecond += duration.milliseconds || 0;
    return $435a2ceaa8778ed8$var$balanceTime(time);
  }
  function $435a2ceaa8778ed8$export$d52ced6badfb9a4c(value, field, amount, options) {
    let mutable = value.copy();
    switch (field) {
      case "era": {
        let eras = value.calendar.getEras();
        let eraIndex = eras.indexOf(value.era);
        if (eraIndex < 0) throw new Error("Invalid era: " + value.era);
        eraIndex = $435a2ceaa8778ed8$var$cycleValue(eraIndex, amount, 0, eras.length - 1, options?.round);
        mutable.era = eras[eraIndex];
        $435a2ceaa8778ed8$export$c4e2ecac49351ef2(mutable);
        break;
      }
      case "year":
        if (mutable.calendar.isInverseEra?.(mutable)) amount = -amount;
        mutable.year = $435a2ceaa8778ed8$var$cycleValue(value.year, amount, -Infinity, 9999, options?.round);
        if (mutable.year === -Infinity) mutable.year = 1;
        if (mutable.calendar.balanceYearMonth) mutable.calendar.balanceYearMonth(mutable, value);
        break;
      case "month":
        mutable.month = $435a2ceaa8778ed8$var$cycleValue(value.month, amount, 1, value.calendar.getMonthsInYear(value), options?.round);
        break;
      case "day":
        mutable.day = $435a2ceaa8778ed8$var$cycleValue(value.day, amount, 1, value.calendar.getDaysInMonth(value), options?.round);
        break;
      default:
        throw new Error("Unsupported field " + field);
    }
    if (value.calendar.balanceDate) value.calendar.balanceDate(mutable);
    $435a2ceaa8778ed8$export$c4e2ecac49351ef2(mutable);
    return mutable;
  }
  function $435a2ceaa8778ed8$export$dd02b3e0007dfe28(value, field, amount, options) {
    let mutable = value.copy();
    switch (field) {
      case "hour": {
        let hours = value.hour;
        let min3 = 0;
        let max3 = 23;
        if (options?.hourCycle === 12) {
          let isPM = hours >= 12;
          min3 = isPM ? 12 : 0;
          max3 = isPM ? 23 : 11;
        }
        mutable.hour = $435a2ceaa8778ed8$var$cycleValue(hours, amount, min3, max3, options?.round);
        break;
      }
      case "minute":
        mutable.minute = $435a2ceaa8778ed8$var$cycleValue(value.minute, amount, 0, 59, options?.round);
        break;
      case "second":
        mutable.second = $435a2ceaa8778ed8$var$cycleValue(value.second, amount, 0, 59, options?.round);
        break;
      case "millisecond":
        mutable.millisecond = $435a2ceaa8778ed8$var$cycleValue(value.millisecond, amount, 0, 999, options?.round);
        break;
      default:
        throw new Error("Unsupported field " + field);
    }
    return mutable;
  }
  function $435a2ceaa8778ed8$var$cycleValue(value, amount, min3, max3, round3 = false) {
    if (round3) {
      value += Math.sign(amount);
      if (value < min3) value = max3;
      let div = Math.abs(amount);
      if (amount > 0) value = Math.ceil(value / div) * div;
      else value = Math.floor(value / div) * div;
      if (value > max3) value = min3;
    } else {
      value += amount;
      if (value < min3) value = max3 - (min3 - value - 1);
      else if (value > max3) value = min3 + (value - max3 - 1);
    }
    return value;
  }
  function $435a2ceaa8778ed8$export$96b1d28349274637(dateTime, duration) {
    let ms;
    if (duration.years != null && duration.years !== 0 || duration.months != null && duration.months !== 0 || duration.weeks != null && duration.weeks !== 0 || duration.days != null && duration.days !== 0) {
      let res2 = $435a2ceaa8778ed8$export$e16d8520af44a096((0, $d07e34cce18680fd$export$b21e0b124e224484)(dateTime), {
        years: duration.years,
        months: duration.months,
        weeks: duration.weeks,
        days: duration.days
      });
      ms = (0, $d07e34cce18680fd$export$5107c82f94518f5c)(res2, dateTime.timeZone);
    } else
      ms = (0, $d07e34cce18680fd$export$bd4fb2bc8bb06fb)(dateTime) - dateTime.offset;
    ms += duration.milliseconds || 0;
    ms += (duration.seconds || 0) * 1e3;
    ms += (duration.minutes || 0) * 6e4;
    ms += (duration.hours || 0) * 36e5;
    let res = (0, $d07e34cce18680fd$export$1b96692a1ba042ac)(ms, dateTime.timeZone);
    return (0, $d07e34cce18680fd$export$b4a036af3fc0b032)(res, dateTime.calendar);
  }
  function $435a2ceaa8778ed8$export$6814caac34ca03c7(dateTime, duration) {
    return $435a2ceaa8778ed8$export$96b1d28349274637(dateTime, $435a2ceaa8778ed8$export$3e2544e88a25bff8(duration));
  }
  function $435a2ceaa8778ed8$export$9a297d111fc86b79(dateTime, field, amount, options) {
    switch (field) {
      case "hour": {
        let min3 = 0;
        let max3 = 23;
        if (options?.hourCycle === 12) {
          let isPM = dateTime.hour >= 12;
          min3 = isPM ? 12 : 0;
          max3 = isPM ? 23 : 11;
        }
        let plainDateTime = (0, $d07e34cce18680fd$export$b21e0b124e224484)(dateTime);
        let minDate = (0, $d07e34cce18680fd$export$b4a036af3fc0b032)($435a2ceaa8778ed8$export$e5d5e1c1822b6e56(plainDateTime, {
          hour: min3
        }), new (0, $93635573935797de$export$80ee6245ec4f29ec)());
        let minAbsolute = [
          (0, $d07e34cce18680fd$export$5107c82f94518f5c)(minDate, dateTime.timeZone, "earlier"),
          (0, $d07e34cce18680fd$export$5107c82f94518f5c)(minDate, dateTime.timeZone, "later")
        ].filter((ms2) => (0, $d07e34cce18680fd$export$1b96692a1ba042ac)(ms2, dateTime.timeZone).day === minDate.day)[0];
        let maxDate = (0, $d07e34cce18680fd$export$b4a036af3fc0b032)($435a2ceaa8778ed8$export$e5d5e1c1822b6e56(plainDateTime, {
          hour: max3
        }), new (0, $93635573935797de$export$80ee6245ec4f29ec)());
        let maxAbsolute = [
          (0, $d07e34cce18680fd$export$5107c82f94518f5c)(maxDate, dateTime.timeZone, "earlier"),
          (0, $d07e34cce18680fd$export$5107c82f94518f5c)(maxDate, dateTime.timeZone, "later")
        ].filter((ms2) => (0, $d07e34cce18680fd$export$1b96692a1ba042ac)(ms2, dateTime.timeZone).day === maxDate.day).pop();
        let ms = (0, $d07e34cce18680fd$export$bd4fb2bc8bb06fb)(dateTime) - dateTime.offset;
        let hours = Math.floor(ms / $435a2ceaa8778ed8$var$ONE_HOUR);
        let remainder = ms % $435a2ceaa8778ed8$var$ONE_HOUR;
        ms = $435a2ceaa8778ed8$var$cycleValue(hours, amount, Math.floor(minAbsolute / $435a2ceaa8778ed8$var$ONE_HOUR), Math.floor(maxAbsolute / $435a2ceaa8778ed8$var$ONE_HOUR), options?.round) * $435a2ceaa8778ed8$var$ONE_HOUR + remainder;
        return (0, $d07e34cce18680fd$export$b4a036af3fc0b032)((0, $d07e34cce18680fd$export$1b96692a1ba042ac)(ms, dateTime.timeZone), dateTime.calendar);
      }
      case "minute":
      case "second":
      case "millisecond":
        return $435a2ceaa8778ed8$export$dd02b3e0007dfe28(dateTime, field, amount, options);
      case "era":
      case "year":
      case "month":
      case "day": {
        let res = $435a2ceaa8778ed8$export$d52ced6badfb9a4c((0, $d07e34cce18680fd$export$b21e0b124e224484)(dateTime), field, amount, options);
        let ms = (0, $d07e34cce18680fd$export$5107c82f94518f5c)(res, dateTime.timeZone);
        return (0, $d07e34cce18680fd$export$b4a036af3fc0b032)((0, $d07e34cce18680fd$export$1b96692a1ba042ac)(ms, dateTime.timeZone), dateTime.calendar);
      }
      default:
        throw new Error("Unsupported field " + field);
    }
  }
  function $435a2ceaa8778ed8$export$31b5430eb18be4f8(dateTime, fields, disambiguation) {
    let plainDateTime = (0, $d07e34cce18680fd$export$b21e0b124e224484)(dateTime);
    let res = $435a2ceaa8778ed8$export$e5d5e1c1822b6e56($435a2ceaa8778ed8$export$adaa4cf7ef1b65be(plainDateTime, fields), fields);
    if (res.compare(plainDateTime) === 0) return dateTime;
    let ms = (0, $d07e34cce18680fd$export$5107c82f94518f5c)(res, dateTime.timeZone, disambiguation);
    return (0, $d07e34cce18680fd$export$b4a036af3fc0b032)((0, $d07e34cce18680fd$export$1b96692a1ba042ac)(ms, dateTime.timeZone), dateTime.calendar);
  }

  // node_modules/@internationalized/date/dist/private/string.mjs
  var $58246871e4652552$var$DATE_RE = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})$/;
  var $58246871e4652552$var$ABSOLUTE_RE = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?:T(\d{2}))?(?::(\d{2}))?(?::(\d{2}))?(\.\d+)?(?:(?:([+-]\d{2})(?::?(\d{2}))?)|Z)$/;
  var $58246871e4652552$var$requiredDurationTimeGroups = [
    "hours",
    "minutes",
    "seconds"
  ];
  var $58246871e4652552$var$requiredDurationGroups = [
    "years",
    "months",
    "weeks",
    "days",
    ...$58246871e4652552$var$requiredDurationTimeGroups
  ];
  function $58246871e4652552$export$6b862160d295c8e(value) {
    let m = value.match($58246871e4652552$var$DATE_RE);
    if (!m) {
      if ($58246871e4652552$var$ABSOLUTE_RE.test(value)) throw new Error(`Invalid ISO 8601 date string: ${value}. Use parseAbsolute() instead.`);
      throw new Error("Invalid ISO 8601 date string: " + value);
    }
    let date = new (0, $2aaf608024c21ca1$export$99faa760c7908e4f)($58246871e4652552$var$parseNumber(m[1], 0, 9999), $58246871e4652552$var$parseNumber(m[2], 1, 12), 1);
    date.day = $58246871e4652552$var$parseNumber(m[3], 1, date.calendar.getDaysInMonth(date));
    return date;
  }
  function $58246871e4652552$var$parseNumber(value, min3, max3) {
    let val = Number(value);
    if (val < min3 || val > max3) throw new RangeError(`Value out of range: ${min3} <= ${val} <= ${max3}`);
    return val;
  }
  function $58246871e4652552$export$f59dee82248f5ad4(time) {
    return `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}:${String(time.second).padStart(2, "0")}${time.millisecond ? String(time.millisecond / 1e3).slice(1) : ""}`;
  }
  function $58246871e4652552$export$60dfd74aa96791bd(date) {
    let gregorianDate = (0, $d07e34cce18680fd$export$b4a036af3fc0b032)(date, new (0, $93635573935797de$export$80ee6245ec4f29ec)());
    let year;
    if (gregorianDate.era === "BC") year = gregorianDate.year === 1 ? "0000" : "-" + String(Math.abs(1 - gregorianDate.year)).padStart(6, "00");
    else year = String(gregorianDate.year).padStart(4, "0");
    return `${year}-${String(gregorianDate.month).padStart(2, "0")}-${String(gregorianDate.day).padStart(2, "0")}`;
  }
  function $58246871e4652552$export$4223de14708adc63(date) {
    return `${$58246871e4652552$export$60dfd74aa96791bd(date)}T${$58246871e4652552$export$f59dee82248f5ad4(date)}`;
  }
  function $58246871e4652552$var$offsetToString(offset3) {
    let sign2 = Math.sign(offset3) < 0 ? "-" : "+";
    offset3 = Math.abs(offset3);
    let offsetHours = Math.floor(offset3 / 36e5);
    let offsetMinutes = Math.floor(offset3 % 36e5 / 6e4);
    let offsetSeconds = Math.floor(offset3 % 36e5 % 6e4 / 1e3);
    let stringOffset = `${sign2}${String(offsetHours).padStart(2, "0")}:${String(offsetMinutes).padStart(2, "0")}`;
    if (offsetSeconds !== 0) stringOffset += `:${String(offsetSeconds).padStart(2, "0")}`;
    return stringOffset;
  }
  function $58246871e4652552$export$bf79f1ebf4b18792(date) {
    return `${$58246871e4652552$export$4223de14708adc63(date)}${$58246871e4652552$var$offsetToString(date.offset)}[${date.timeZone}]`;
  }

  // node_modules/@internationalized/date/dist/private/CalendarDate.mjs
  function $2aaf608024c21ca1$var$shiftArgs(args) {
    let calendar = typeof args[0] === "object" ? args.shift() : new (0, $93635573935797de$export$80ee6245ec4f29ec)();
    let era;
    if (typeof args[0] === "string") era = args.shift();
    else {
      let eras = calendar.getEras();
      era = eras[eras.length - 1];
    }
    let year = args.shift();
    let month = args.shift();
    let day = args.shift();
    return [
      calendar,
      era,
      year,
      month,
      day
    ];
  }
  var $2aaf608024c21ca1$export$99faa760c7908e4f = class _$2aaf608024c21ca1$export$99faa760c7908e4f {
    // This prevents TypeScript from allowing other types with the same fields to match.
    // i.e. a ZonedDateTime should not be be passable to a parameter that expects CalendarDate.
    // If that behavior is desired, use the AnyCalendarDate interface instead.
    // @ts-ignore
    #type;
    constructor(...args) {
      let [calendar, era, year, month, day] = $2aaf608024c21ca1$var$shiftArgs(args);
      this.calendar = calendar;
      this.era = era;
      this.year = year;
      this.month = month;
      this.day = day;
      (0, $435a2ceaa8778ed8$export$c4e2ecac49351ef2)(this);
    }
    /** Returns a copy of this date. */
    copy() {
      if (this.era) return new _$2aaf608024c21ca1$export$99faa760c7908e4f(this.calendar, this.era, this.year, this.month, this.day);
      else return new _$2aaf608024c21ca1$export$99faa760c7908e4f(this.calendar, this.year, this.month, this.day);
    }
    /** Returns a new `CalendarDate` with the given duration added to it. */
    add(duration) {
      return (0, $435a2ceaa8778ed8$export$e16d8520af44a096)(this, duration);
    }
    /** Returns a new `CalendarDate` with the given duration subtracted from it. */
    subtract(duration) {
      return (0, $435a2ceaa8778ed8$export$4e2d2ead65e5f7e3)(this, duration);
    }
    /**
    * Returns a new `CalendarDate` with the given fields set to the provided values. Other fields
    * will be constrained accordingly.
    */
    set(fields) {
      return (0, $435a2ceaa8778ed8$export$adaa4cf7ef1b65be)(this, fields);
    }
    /**
    * Returns a new `CalendarDate` with the given field adjusted by a specified amount.
    * When the resulting value reaches the limits of the field, it wraps around.
    */
    cycle(field, amount, options) {
      return (0, $435a2ceaa8778ed8$export$d52ced6badfb9a4c)(this, field, amount, options);
    }
    /**
    * Converts the date to a native JavaScript Date object, with the time set to midnight in the
    * given time zone.
    */
    toDate(timeZone) {
      return (0, $d07e34cce18680fd$export$e67a095c620b86fe)(this, timeZone);
    }
    /** Converts the date to an ISO 8601 formatted string. */
    toString() {
      return (0, $58246871e4652552$export$60dfd74aa96791bd)(this);
    }
    /**
    * Compares this date with another. A negative result indicates that this date is before the given
    * one, and a positive date indicates that it is after.
    */
    compare(b) {
      return (0, $ad063034c8620db8$export$68781ddf31c0090f)(this, b);
    }
  };
  var $2aaf608024c21ca1$export$ca871e8dbb80966f = class _$2aaf608024c21ca1$export$ca871e8dbb80966f {
    // This prevents TypeScript from allowing other types with the same fields to match.
    // @ts-ignore
    #type;
    constructor(...args) {
      let [calendar, era, year, month, day] = $2aaf608024c21ca1$var$shiftArgs(args);
      this.calendar = calendar;
      this.era = era;
      this.year = year;
      this.month = month;
      this.day = day;
      this.hour = args.shift() || 0;
      this.minute = args.shift() || 0;
      this.second = args.shift() || 0;
      this.millisecond = args.shift() || 0;
      (0, $435a2ceaa8778ed8$export$c4e2ecac49351ef2)(this);
    }
    /** Returns a copy of this date. */
    copy() {
      if (this.era) return new _$2aaf608024c21ca1$export$ca871e8dbb80966f(this.calendar, this.era, this.year, this.month, this.day, this.hour, this.minute, this.second, this.millisecond);
      else return new _$2aaf608024c21ca1$export$ca871e8dbb80966f(this.calendar, this.year, this.month, this.day, this.hour, this.minute, this.second, this.millisecond);
    }
    /** Returns a new `CalendarDateTime` with the given duration added to it. */
    add(duration) {
      return (0, $435a2ceaa8778ed8$export$e16d8520af44a096)(this, duration);
    }
    /** Returns a new `CalendarDateTime` with the given duration subtracted from it. */
    subtract(duration) {
      return (0, $435a2ceaa8778ed8$export$4e2d2ead65e5f7e3)(this, duration);
    }
    /**
    * Returns a new `CalendarDateTime` with the given fields set to the provided values. Other fields
    * will be constrained accordingly.
    */
    set(fields) {
      return (0, $435a2ceaa8778ed8$export$adaa4cf7ef1b65be)((0, $435a2ceaa8778ed8$export$e5d5e1c1822b6e56)(this, fields), fields);
    }
    /**
    * Returns a new `CalendarDateTime` with the given field adjusted by a specified amount.
    * When the resulting value reaches the limits of the field, it wraps around.
    */
    cycle(field, amount, options) {
      switch (field) {
        case "era":
        case "year":
        case "month":
        case "day":
          return (0, $435a2ceaa8778ed8$export$d52ced6badfb9a4c)(this, field, amount, options);
        default:
          return (0, $435a2ceaa8778ed8$export$dd02b3e0007dfe28)(this, field, amount, options);
      }
    }
    /** Converts the date to a native JavaScript Date object in the given time zone. */
    toDate(timeZone, disambiguation) {
      return (0, $d07e34cce18680fd$export$e67a095c620b86fe)(this, timeZone, disambiguation);
    }
    /** Converts the date to an ISO 8601 formatted string. */
    toString() {
      return (0, $58246871e4652552$export$4223de14708adc63)(this);
    }
    /**
    * Compares this date with another. A negative result indicates that this date is before the given
    * one, and a positive date indicates that it is after.
    */
    compare(b) {
      let res = (0, $ad063034c8620db8$export$68781ddf31c0090f)(this, b);
      if (res === 0) return (0, $ad063034c8620db8$export$c19a80a9721b80f6)(this, (0, $d07e34cce18680fd$export$b21e0b124e224484)(b));
      return res;
    }
  };
  var $2aaf608024c21ca1$export$d3b7288e7994edea = class _$2aaf608024c21ca1$export$d3b7288e7994edea {
    // This prevents TypeScript from allowing other types with the same fields to match.
    // @ts-ignore
    #type;
    constructor(...args) {
      let [calendar, era, year, month, day] = $2aaf608024c21ca1$var$shiftArgs(args);
      let timeZone = args.shift();
      let offset3 = args.shift();
      this.calendar = calendar;
      this.era = era;
      this.year = year;
      this.month = month;
      this.day = day;
      this.timeZone = timeZone;
      this.offset = offset3;
      this.hour = args.shift() || 0;
      this.minute = args.shift() || 0;
      this.second = args.shift() || 0;
      this.millisecond = args.shift() || 0;
      (0, $435a2ceaa8778ed8$export$c4e2ecac49351ef2)(this);
    }
    /** Returns a copy of this date. */
    copy() {
      if (this.era) return new _$2aaf608024c21ca1$export$d3b7288e7994edea(this.calendar, this.era, this.year, this.month, this.day, this.timeZone, this.offset, this.hour, this.minute, this.second, this.millisecond);
      else return new _$2aaf608024c21ca1$export$d3b7288e7994edea(this.calendar, this.year, this.month, this.day, this.timeZone, this.offset, this.hour, this.minute, this.second, this.millisecond);
    }
    /** Returns a new `ZonedDateTime` with the given duration added to it. */
    add(duration) {
      return (0, $435a2ceaa8778ed8$export$96b1d28349274637)(this, duration);
    }
    /** Returns a new `ZonedDateTime` with the given duration subtracted from it. */
    subtract(duration) {
      return (0, $435a2ceaa8778ed8$export$6814caac34ca03c7)(this, duration);
    }
    /**
    * Returns a new `ZonedDateTime` with the given fields set to the provided values. Other fields
    * will be constrained accordingly.
    */
    set(fields, disambiguation) {
      return (0, $435a2ceaa8778ed8$export$31b5430eb18be4f8)(this, fields, disambiguation);
    }
    /**
    * Returns a new `ZonedDateTime` with the given field adjusted by a specified amount.
    * When the resulting value reaches the limits of the field, it wraps around.
    */
    cycle(field, amount, options) {
      return (0, $435a2ceaa8778ed8$export$9a297d111fc86b79)(this, field, amount, options);
    }
    /** Converts the date to a native JavaScript Date object. */
    toDate() {
      return (0, $d07e34cce18680fd$export$83aac07b4c37b25)(this);
    }
    /**
    * Converts the date to an ISO 8601 formatted string, including the UTC offset and time zone
    * identifier.
    */
    toString() {
      return (0, $58246871e4652552$export$bf79f1ebf4b18792)(this);
    }
    /** Converts the date to an ISO 8601 formatted string in UTC. */
    toAbsoluteString() {
      return this.toDate().toISOString();
    }
    /**
    * Compares this date with another. A negative result indicates that this date is before the given
    * one, and a positive date indicates that it is after.
    */
    compare(b) {
      return this.toDate().getTime() - (0, $d07e34cce18680fd$export$84c95a83c799e074)(b, this.timeZone).toDate().getTime();
    }
  };

  // node_modules/@internationalized/date/dist/private/DateFormatter.mjs
  var $12a3c853105e5a70$var$formatterCache = /* @__PURE__ */ new Map();
  var $12a3c853105e5a70$export$ad991b66133851cf = class {
    constructor(locale, options = {}) {
      this.formatter = $12a3c853105e5a70$var$getCachedDateFormatter(locale, options);
      this.options = options;
    }
    /**
    * Formats a date as a string according to the locale and format options passed to the
    * constructor.
    */
    format(value) {
      return this.formatter.format(value);
    }
    /** Formats a date to an array of parts such as separators, numbers, punctuation, and more. */
    formatToParts(value) {
      return this.formatter.formatToParts(value);
    }
    /** Formats a date range as a string. */
    formatRange(start, end) {
      if (typeof this.formatter.formatRange === "function")
        return this.formatter.formatRange(start, end);
      if (end < start) throw new RangeError("End date must be >= start date");
      return `${this.formatter.format(start)} \u2013 ${this.formatter.format(end)}`;
    }
    /** Formats a date range as an array of parts. */
    formatRangeToParts(start, end) {
      if (typeof this.formatter.formatRangeToParts === "function")
        return this.formatter.formatRangeToParts(start, end);
      if (end < start) throw new RangeError("End date must be >= start date");
      let startParts = this.formatter.formatToParts(start);
      let endParts = this.formatter.formatToParts(end);
      return [
        ...startParts.map((p) => ({
          ...p,
          source: "startRange"
        })),
        {
          type: "literal",
          value: " \u2013 ",
          source: "shared"
        },
        ...endParts.map((p) => ({
          ...p,
          source: "endRange"
        }))
      ];
    }
    /** Returns the resolved formatting options based on the values passed to the constructor. */
    resolvedOptions() {
      let resolvedOptions = this.formatter.resolvedOptions();
      if ($12a3c853105e5a70$var$hasBuggyResolvedHourCycle()) {
        if (!this.resolvedHourCycle) this.resolvedHourCycle = $12a3c853105e5a70$var$getResolvedHourCycle(resolvedOptions.locale, this.options);
        resolvedOptions.hourCycle = this.resolvedHourCycle;
        resolvedOptions.hour12 = this.resolvedHourCycle === "h11" || this.resolvedHourCycle === "h12";
      }
      if (resolvedOptions.calendar === "ethiopic-amete-alem") resolvedOptions.calendar = "ethioaa";
      return resolvedOptions;
    }
  };
  var $12a3c853105e5a70$var$hour12Preferences = {
    true: {
      // Only Japanese uses the h11 style for 12 hour time. All others use h12.
      ja: "h11"
    },
    false: {}
  };
  function $12a3c853105e5a70$var$getCachedDateFormatter(locale, options = {}) {
    if (typeof options.hour12 === "boolean" && $12a3c853105e5a70$var$hasBuggyHour12Behavior()) {
      options = {
        ...options
      };
      let pref = $12a3c853105e5a70$var$hour12Preferences[String(options.hour12)][locale.split("-")[0]];
      let defaultHourCycle = options.hour12 ? "h12" : "h23";
      options.hourCycle = pref ?? defaultHourCycle;
      delete options.hour12;
    }
    let cacheKey = locale + (options ? Object.entries(options).sort((a, b) => a[0] < b[0] ? -1 : 1).join() : "");
    if ($12a3c853105e5a70$var$formatterCache.has(cacheKey)) return $12a3c853105e5a70$var$formatterCache.get(cacheKey);
    let numberFormatter = new Intl.DateTimeFormat(locale, options);
    $12a3c853105e5a70$var$formatterCache.set(cacheKey, numberFormatter);
    return numberFormatter;
  }
  var $12a3c853105e5a70$var$_hasBuggyHour12Behavior = null;
  function $12a3c853105e5a70$var$hasBuggyHour12Behavior() {
    if ($12a3c853105e5a70$var$_hasBuggyHour12Behavior == null) $12a3c853105e5a70$var$_hasBuggyHour12Behavior = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      hour12: false
    }).format(new Date(2020, 2, 3, 0)) === "24";
    return $12a3c853105e5a70$var$_hasBuggyHour12Behavior;
  }
  var $12a3c853105e5a70$var$_hasBuggyResolvedHourCycle = null;
  function $12a3c853105e5a70$var$hasBuggyResolvedHourCycle() {
    if ($12a3c853105e5a70$var$_hasBuggyResolvedHourCycle == null) $12a3c853105e5a70$var$_hasBuggyResolvedHourCycle = new Intl.DateTimeFormat("fr", {
      hour: "numeric",
      hour12: false
    }).resolvedOptions().hourCycle === "h12";
    return $12a3c853105e5a70$var$_hasBuggyResolvedHourCycle;
  }
  function $12a3c853105e5a70$var$getResolvedHourCycle(locale, options) {
    if (!options.timeStyle && !options.hour) return void 0;
    locale = locale.replace(/(-u-)?-nu-[a-zA-Z0-9]+/, "");
    locale += (locale.includes("-u-") ? "" : "-u") + "-nu-latn";
    let formatter = $12a3c853105e5a70$var$getCachedDateFormatter(locale, {
      ...options,
      timeZone: void 0
      // use local timezone
    });
    let min3 = parseInt(formatter.formatToParts(new Date(2020, 2, 3, 0)).find((p) => p.type === "hour").value, 10);
    let max3 = parseInt(formatter.formatToParts(new Date(2020, 2, 3, 23)).find((p) => p.type === "hour").value, 10);
    if (min3 === 0 && max3 === 23) return "h23";
    if (min3 === 24 && max3 === 23) return "h24";
    if (min3 === 0 && max3 === 11) return "h11";
    if (min3 === 12 && max3 === 11) return "h12";
    throw new Error("Unexpected hour cycle result");
  }

  // node_modules/@zag-js/date-utils/dist/constrain.mjs
  function alignCenter(date, duration, locale, min3, max3) {
    const halfDuration = {};
    for (let prop in duration) {
      const key = prop;
      const value = duration[key];
      if (value == null) continue;
      halfDuration[key] = Math.floor(value / 2);
      if (halfDuration[key] > 0 && value % 2 === 0) halfDuration[key]--;
    }
    return constrainStart(date, alignStart(date, duration, locale).subtract(halfDuration), duration, locale, min3, max3);
  }
  function alignStart(date, duration, locale, min3, max3) {
    let aligned = date;
    if (duration.years) aligned = $ad063034c8620db8$export$f91e89d3d0406102(date);
    else if (duration.months) aligned = $ad063034c8620db8$export$a5a3b454ada2268e(date);
    else if (duration.weeks) aligned = $ad063034c8620db8$export$42c81a444fbfb5d4(date, locale);
    return constrainStart(date, aligned, duration, locale, min3, max3);
  }
  function alignEnd(date, duration, locale, min3, max3) {
    let d = { ...duration };
    if (d.days) d.days--;
    else if (d.weeks) d.weeks--;
    else if (d.months) d.months--;
    else if (d.years) d.years--;
    return constrainStart(date, alignStart(date, duration, locale).subtract(d), duration, locale, min3, max3);
  }
  function constrainStart(date, aligned, duration, locale, min3, max3) {
    if (min3 && date.compare(min3) >= 0) aligned = $ad063034c8620db8$export$a75f2bff57811055(aligned, alignStart($d07e34cce18680fd$export$93522d1a439f3617(min3), duration, locale));
    if (max3 && date.compare(max3) <= 0) aligned = $ad063034c8620db8$export$5c333a116e949cdd(aligned, alignEnd($d07e34cce18680fd$export$93522d1a439f3617(max3), duration, locale));
    return aligned;
  }
  function constrainValue(date, minValue, maxValue) {
    const dateOnly = $d07e34cce18680fd$export$93522d1a439f3617(date);
    const minOnly = minValue ? $d07e34cce18680fd$export$93522d1a439f3617(minValue) : void 0;
    const maxOnly = maxValue ? $d07e34cce18680fd$export$93522d1a439f3617(maxValue) : void 0;
    let constrainedDateOnly = dateOnly;
    if (minOnly) constrainedDateOnly = $ad063034c8620db8$export$a75f2bff57811055(constrainedDateOnly, minOnly);
    if (maxOnly) constrainedDateOnly = $ad063034c8620db8$export$5c333a116e949cdd(constrainedDateOnly, maxOnly);
    if (constrainedDateOnly.compare(dateOnly) === 0) return date;
    if ("hour" in date) return date.set({
      year: constrainedDateOnly.year,
      month: constrainedDateOnly.month,
      day: constrainedDateOnly.day
    });
    return constrainedDateOnly;
  }

  // node_modules/@zag-js/date-utils/dist/align.mjs
  function alignDate(date, alignment, duration, locale, min3, max3) {
    switch (alignment) {
      case "start":
        return alignStart(date, duration, locale, min3, max3);
      case "end":
        return alignEnd(date, duration, locale, min3, max3);
      default:
        return alignCenter(date, duration, locale, min3, max3);
    }
  }

  // node_modules/@zag-js/date-utils/dist/assertion.mjs
  function isDateEqual(dateA, dateB) {
    if (dateA == null || dateB == null) return dateA === dateB;
    if (!("hour" in dateA) && !("hour" in dateB)) return $ad063034c8620db8$export$ea39ec197993aef0(dateA, dateB);
    return $d07e34cce18680fd$export$b21e0b124e224484(dateA).compare($d07e34cce18680fd$export$b21e0b124e224484(dateB)) === 0;
  }
  function isDateUnavailable(date, isUnavailable, locale, minValue, maxValue) {
    if (!date) return false;
    if (isUnavailable?.(date, locale)) return true;
    return isDateOutsideRange(date, minValue, maxValue);
  }
  function isDateOutsideRange(date, startDate, endDate) {
    return startDate != null && date.compare(startDate) < 0 || endDate != null && date.compare(endDate) > 0;
  }
  function isPreviousRangeInvalid(startDate, minValue, maxValue) {
    const prevDate = startDate.subtract({ days: 1 });
    return $ad063034c8620db8$export$ea39ec197993aef0(prevDate, startDate) || isDateOutsideRange(prevDate, minValue, maxValue);
  }
  function isNextRangeInvalid(endDate, minValue, maxValue) {
    const nextDate = endDate.add({ days: 1 });
    return $ad063034c8620db8$export$ea39ec197993aef0(nextDate, endDate) || isDateOutsideRange(nextDate, minValue, maxValue);
  }

  // node_modules/@zag-js/date-utils/dist/duration.mjs
  function getUnitDuration(duration) {
    let clone = { ...duration };
    for (let key in clone) clone[key] = 1;
    return clone;
  }
  function getEndDate(startDate, duration) {
    let clone = { ...duration };
    if (clone.days) clone.days--;
    else clone.days = -1;
    return startDate.add(clone);
  }

  // node_modules/@zag-js/date-utils/dist/get-era-format.mjs
  function getEraFormat(date) {
    if (!date) return void 0;
    const id = date.calendar.identifier;
    if (id === "gregory" || id === "iso8601") return date.era === "BC" ? "short" : void 0;
    return "short";
  }

  // node_modules/@zag-js/date-utils/dist/formatter.mjs
  function getDayFormatter(locale, timeZone, referenceDate) {
    const date = referenceDate ?? $d07e34cce18680fd$export$b21e0b124e224484($ad063034c8620db8$export$d0bdf45af03a6ea3(timeZone));
    return new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      weekday: "long",
      month: "long",
      year: "numeric",
      day: "numeric",
      era: getEraFormat(date),
      calendar: date.calendar.identifier,
      timeZone
    });
  }
  function getMonthFormatter(locale, timeZone, referenceDate) {
    const date = referenceDate ?? $ad063034c8620db8$export$d0bdf45af03a6ea3(timeZone);
    return new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      month: "long",
      year: "numeric",
      era: getEraFormat(date),
      calendar: date.calendar.identifier,
      timeZone
    });
  }

  // node_modules/@zag-js/date-utils/dist/format.mjs
  function formatRange(startDate, endDate, formatter, toString, timeZone) {
    let parts4 = formatter.formatRangeToParts(startDate.toDate(timeZone), endDate.toDate(timeZone));
    let separatorIndex = -1;
    for (let i = 0; i < parts4.length; i++) {
      let part2 = parts4[i];
      if (part2.source === "shared" && part2.type === "literal") separatorIndex = i;
      else if (part2.source === "endRange") break;
    }
    let start = "";
    let end = "";
    for (let i = 0; i < parts4.length; i++) if (i < separatorIndex) start += parts4[i].value;
    else if (i > separatorIndex) end += parts4[i].value;
    return toString(start, end);
  }
  function formatSelectedDate(startDate, endDate, locale, timeZone) {
    if (!startDate) return "";
    let start = startDate;
    let end = endDate ?? startDate;
    let formatter = getDayFormatter(locale, timeZone);
    if ($ad063034c8620db8$export$ea39ec197993aef0(start, end)) return formatter.format(start.toDate(timeZone));
    return formatRange(start, end, formatter, (start2, end2) => `${start2} \u2013 ${end2}`, timeZone);
  }

  // node_modules/@zag-js/date-utils/dist/date-month.mjs
  var daysOfTheWeek = [
    "sun",
    "mon",
    "tue",
    "wed",
    "thu",
    "fri",
    "sat"
  ];
  function normalizeFirstDayOfWeek(firstDayOfWeek) {
    return firstDayOfWeek != null ? daysOfTheWeek[firstDayOfWeek] : void 0;
  }
  function getStartOfWeek(date, locale, firstDayOfWeek) {
    const firstDay = normalizeFirstDayOfWeek(firstDayOfWeek);
    return $ad063034c8620db8$export$42c81a444fbfb5d4(date, locale, firstDay);
  }
  function getDaysInWeek(weekIndex, from, locale, firstDayOfWeek) {
    const weekDate = from.add({ weeks: weekIndex });
    const dates = [];
    let date = getStartOfWeek(weekDate, locale, firstDayOfWeek);
    while (dates.length < 7) {
      dates.push(date);
      let nextDate = date.add({ days: 1 });
      if ($ad063034c8620db8$export$ea39ec197993aef0(date, nextDate)) break;
      date = nextDate;
    }
    return dates;
  }
  function getMonthDays(from, locale, numOfWeeks, firstDayOfWeek) {
    const firstDay = normalizeFirstDayOfWeek(firstDayOfWeek);
    const monthWeeks = numOfWeeks ?? $ad063034c8620db8$export$ccc1b2479e7dd654(from, locale, firstDay);
    return [...new Array(monthWeeks).keys()].map((week) => getDaysInWeek(week, from, locale, firstDayOfWeek));
  }
  function getWeekdayFormats(locale, timeZone) {
    const longFormat = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      weekday: "long",
      timeZone
    });
    const shortFormat = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      weekday: "short",
      timeZone
    });
    const narrowFormat = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      weekday: "narrow",
      timeZone
    });
    return (value) => {
      const date = value instanceof Date ? value : value.toDate(timeZone);
      return {
        value,
        short: shortFormat.format(date),
        long: longFormat.format(date),
        narrow: narrowFormat.format(date)
      };
    };
  }
  function getWeekDays(date, startOfWeekProp, timeZone, locale) {
    const firstDayOfWeek = getStartOfWeek(date, locale, startOfWeekProp);
    const weeks = [...new Array(7).keys()];
    const format = getWeekdayFormats(locale, timeZone);
    return weeks.map((index) => format(firstDayOfWeek.add({ days: index })));
  }
  function getMonthNames(locale, format = "long", referenceDate) {
    if (!referenceDate || referenceDate.calendar.identifier === "gregory" || referenceDate.calendar.identifier === "iso8601") {
      const date2 = new Date(2021, 0, 1);
      const monthNames2 = [];
      for (let i = 0; i < 12; i++) {
        monthNames2.push(date2.toLocaleString(locale, { month: format }));
        date2.setMonth(date2.getMonth() + 1);
      }
      return monthNames2;
    }
    const date = $d07e34cce18680fd$export$93522d1a439f3617(referenceDate);
    const monthCount = date.calendar.getMonthsInYear(date);
    const formatter = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      month: format,
      calendar: date.calendar.identifier,
      timeZone: "UTC"
    });
    const monthNames = [];
    for (let month = 1; month <= monthCount; month++) {
      const d = date.set({ month });
      monthNames.push(formatter.format(d.toDate("UTC")));
    }
    return monthNames;
  }
  function getWeekOfYear(date, locale) {
    const mondayOfWeek = $ad063034c8620db8$export$42c81a444fbfb5d4(date, locale, "mon");
    const jan4 = mondayOfWeek.add({ days: 3 }).set({
      month: 1,
      day: 4
    });
    const week1Monday = $ad063034c8620db8$export$42c81a444fbfb5d4(jan4, locale, "mon");
    const julianMonday = mondayOfWeek.calendar.toJulianDay(mondayOfWeek);
    const julianWeek1 = week1Monday.calendar.toJulianDay(week1Monday);
    return 1 + Math.floor((julianMonday - julianWeek1) / 7);
  }

  // node_modules/@zag-js/date-utils/dist/date-year.mjs
  function getYearsRange(range) {
    const years = [];
    for (let year = range.from; year <= range.to; year += 1) years.push(year);
    return years;
  }
  var DEFAULT_MIN_YEAR = 1900;
  var DEFAULT_MAX_YEAR = 2099;
  function getDefaultYearRange(referenceDate, min3, max3) {
    const calendar = referenceDate.calendar;
    return {
      from: min3?.year ?? $d07e34cce18680fd$export$b4a036af3fc0b032(new $2aaf608024c21ca1$export$99faa760c7908e4f(DEFAULT_MIN_YEAR, 1, 1), calendar).year,
      to: max3?.year ?? $d07e34cce18680fd$export$b4a036af3fc0b032(new $2aaf608024c21ca1$export$99faa760c7908e4f(DEFAULT_MAX_YEAR, 12, 31), calendar).year
    };
  }
  var FUTURE_YEAR_COERCION = 10;
  function normalizeYear(year) {
    if (!year) return;
    if (year.length === 3) return year.padEnd(4, "0");
    if (year.length === 2) {
      const currentYear = (/* @__PURE__ */ new Date()).getFullYear();
      const fullYear = Math.floor(currentYear / 100) * 100 + parseInt(year.slice(-2), 10);
      return fullYear > currentYear + FUTURE_YEAR_COERCION ? (fullYear - 100).toString() : fullYear.toString();
    }
    return year;
  }
  function getDecadeRange(year) {
    const computedYear = year - year % 10;
    const years = [];
    for (let i = 0; i < 10; i += 1) {
      const value = computedYear + i;
      years.push(value);
    }
    return years;
  }

  // node_modules/@zag-js/date-utils/dist/mutation.mjs
  function getTodayDate(timeZone, calendar) {
    const tod = $ad063034c8620db8$export$d0bdf45af03a6ea3(timeZone ?? $ad063034c8620db8$export$aa8b41735afcabd2());
    if (calendar) return $d07e34cce18680fd$export$b4a036af3fc0b032(tod, calendar);
    return tod;
  }

  // node_modules/@zag-js/date-utils/dist/pagination.mjs
  function getAdjustedDateFn(visibleDuration, locale, minValue, maxValue) {
    return function getDate(options) {
      const { startDate, focusedDate } = options;
      const endDate = getEndDate(startDate, visibleDuration);
      if (isDateOutsideRange(focusedDate, minValue, maxValue)) return {
        startDate,
        focusedDate: constrainValue(focusedDate, minValue, maxValue),
        endDate
      };
      if (focusedDate.compare(startDate) < 0) return {
        startDate: alignEnd(focusedDate, visibleDuration, locale, minValue, maxValue),
        focusedDate: constrainValue(focusedDate, minValue, maxValue),
        endDate
      };
      if (focusedDate.compare(endDate) > 0) return {
        startDate: alignStart(focusedDate, visibleDuration, locale, minValue, maxValue),
        endDate,
        focusedDate: constrainValue(focusedDate, minValue, maxValue)
      };
      return {
        startDate,
        endDate,
        focusedDate: constrainValue(focusedDate, minValue, maxValue)
      };
    };
  }
  function getNextPage(focusedDate, startDate, visibleDuration, locale, minValue, maxValue) {
    const adjust = getAdjustedDateFn(visibleDuration, locale, minValue, maxValue);
    const start = startDate.add(visibleDuration);
    return adjust({
      focusedDate: focusedDate.add(visibleDuration),
      startDate: alignStart(constrainStart(focusedDate, start, visibleDuration, locale, minValue, maxValue), visibleDuration, locale)
    });
  }
  function getPreviousPage(focusedDate, startDate, visibleDuration, locale, minValue, maxValue) {
    const adjust = getAdjustedDateFn(visibleDuration, locale, minValue, maxValue);
    let start = startDate.subtract(visibleDuration);
    return adjust({
      focusedDate: focusedDate.subtract(visibleDuration),
      startDate: alignStart(constrainStart(focusedDate, start, visibleDuration, locale, minValue, maxValue), visibleDuration, locale)
    });
  }
  function getNextSection(focusedDate, startDate, larger, visibleDuration, locale, minValue, maxValue) {
    const adjust = getAdjustedDateFn(visibleDuration, locale, minValue, maxValue);
    if (!larger && !visibleDuration.days) return adjust({
      focusedDate: focusedDate.add(getUnitDuration(visibleDuration)),
      startDate
    });
    if (visibleDuration.days) return getNextPage(focusedDate, startDate, visibleDuration, locale, minValue, maxValue);
    if (visibleDuration.weeks) return adjust({
      focusedDate: focusedDate.add({ months: 1 }),
      startDate
    });
    if (visibleDuration.months || visibleDuration.years) return adjust({
      focusedDate: focusedDate.add({ years: 1 }),
      startDate
    });
  }
  function getPreviousSection(focusedDate, startDate, larger, visibleDuration, locale, minValue, maxValue) {
    const adjust = getAdjustedDateFn(visibleDuration, locale, minValue, maxValue);
    if (!larger && !visibleDuration.days) return adjust({
      focusedDate: focusedDate.subtract(getUnitDuration(visibleDuration)),
      startDate
    });
    if (visibleDuration.days) return getPreviousPage(focusedDate, startDate, visibleDuration, locale, minValue, maxValue);
    if (visibleDuration.weeks) return adjust({
      focusedDate: focusedDate.subtract({ months: 1 }),
      startDate
    });
    if (visibleDuration.months || visibleDuration.years) return adjust({
      focusedDate: focusedDate.subtract({ years: 1 }),
      startDate
    });
  }

  // node_modules/@zag-js/date-utils/dist/locale.mjs
  var digitsCache = /* @__PURE__ */ new Map();
  function getLocaleDigits(locale) {
    let digits = digitsCache.get(locale);
    if (digits != null) return digits;
    digits = "0123456789" + new Intl.NumberFormat(locale, { useGrouping: false }).format(1234567890);
    digitsCache.set(locale, digits);
    return digits;
  }
  var isDigit = (char, locale) => {
    return locale ? getLocaleDigits(locale).includes(char) : /\d/.test(char);
  };
  var isValidCharacter = (char, separator, locale) => {
    if (!char) return true;
    if (char.length !== 1) return true;
    return isDigit(char, locale) || separator.includes(char);
  };
  var ensureValidCharacters = (value, separator, locale) => {
    return value.split("").filter((char) => isValidCharacter(char, separator, locale)).join("");
  };
  var separatorCache = /* @__PURE__ */ new Map();
  function getLocaleSeparator(locale) {
    let separator = separatorCache.get(locale);
    if (separator != null) return separator;
    const literal = new Intl.DateTimeFormat(locale).formatToParts(/* @__PURE__ */ new Date()).find((part2) => part2.type === "literal");
    separator = literal ? literal.value : "/";
    separatorCache.set(locale, separator);
    return separator;
  }

  // node_modules/@zag-js/date-utils/dist/parse-date.mjs
  var isValidYear = (year) => year != null && year.length === 4;
  var isValidMonth = (month) => month != null && parseFloat(month) <= 12;
  var isValidDay = (day) => day != null && parseFloat(day) <= 31;
  function parseDateString(date, locale, timeZone) {
    let { year, month, day } = extract(createRegex(locale, timeZone), date) ?? {};
    if (year != null || month != null || day != null) {
      const curr = /* @__PURE__ */ new Date();
      year || (year = curr.getFullYear().toString());
      month || (month = (curr.getMonth() + 1).toString());
      day || (day = curr.getDate().toString());
    }
    if (!isValidYear(year)) year = normalizeYear(year);
    if (isValidYear(year) && isValidMonth(month) && isValidDay(day)) return new $2aaf608024c21ca1$export$99faa760c7908e4f(+year, +month, +day);
    const time = Date.parse(date);
    if (!isNaN(time)) {
      const date2 = new Date(time);
      return new $2aaf608024c21ca1$export$99faa760c7908e4f(date2.getFullYear(), date2.getMonth() + 1, date2.getDate());
    }
  }
  function createRegex(locale, timeZone) {
    return new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      day: "numeric",
      month: "numeric",
      year: "numeric",
      timeZone
    }).formatToParts(new Date(2e3, 11, 25)).map(({ type, value }) => type === "literal" ? `${value}?` : `((?!=<${type}>)\\d+)?`).join("");
  }
  function extract(pattern, str) {
    const matches = str.match(pattern);
    return pattern.toString().match(/<(.+?)>/g)?.map((group) => {
      const groupMatches = group.match(/<(.+)>/);
      if (!groupMatches || groupMatches.length <= 0) return null;
      return group.match(/<(.+)>/)?.[1];
    }).reduce((acc, curr, index) => {
      if (!curr) return acc;
      if (matches && matches.length > index) acc[curr] = matches[index + 1];
      else acc[curr] = null;
      return acc;
    }, {});
  }

  // node_modules/@zag-js/date-utils/dist/preset.mjs
  function getDateRangePreset(preset, locale, timeZone, startOfWeek) {
    const today = $d07e34cce18680fd$export$93522d1a439f3617($ad063034c8620db8$export$461939dd4422153(timeZone));
    const weekStart = getStartOfWeek(today, locale, startOfWeek);
    const lastWeekStart = weekStart.add({ weeks: -1 });
    const lastMonth = today.add({ months: -1 });
    const lastYear = today.add({ years: -1 });
    const quarterStart = $ad063034c8620db8$export$a5a3b454ada2268e(today.add({ months: -((today.month - 1) % 3) }));
    const lastQuarterStart = quarterStart.add({ months: -3 });
    switch (preset) {
      case "thisWeek":
        return [weekStart, weekStart.add({ days: 6 })];
      case "lastWeek":
        return [lastWeekStart, lastWeekStart.add({ days: 6 })];
      case "thisMonth":
        return [$ad063034c8620db8$export$a5a3b454ada2268e(today), today];
      case "lastMonth":
        return [$ad063034c8620db8$export$a5a3b454ada2268e(lastMonth), $ad063034c8620db8$export$a2258d9c4118825c(lastMonth)];
      case "thisQuarter":
        return [quarterStart, today];
      case "lastQuarter":
        return [lastQuarterStart, quarterStart.add({ days: -1 })];
      case "thisYear":
        return [$ad063034c8620db8$export$f91e89d3d0406102(today), today];
      case "lastYear":
        return [$ad063034c8620db8$export$f91e89d3d0406102(lastYear), $ad063034c8620db8$export$8b7aa55c66d5569e(lastYear)];
      case "last3Days":
        return [today.add({ days: -2 }), today];
      case "last7Days":
        return [today.add({ days: -6 }), today];
      case "last14Days":
        return [today.add({ days: -13 }), today];
      case "last30Days":
        return [today.add({ days: -29 }), today];
      case "last90Days":
        return [today.add({ days: -89 }), today];
      default:
        throw new Error(`Invalid date range preset: ${preset}`);
    }
  }

  // node_modules/@zag-js/date-picker/dist/date-picker.dom.mjs
  var getLabelId2 = (ctx, index) => ctx.ids?.label?.(index) ?? `datepicker:${ctx.id}:label:${index}`;
  var getRootId2 = (ctx) => ctx.ids?.root ?? `datepicker:${ctx.id}`;
  var getTableId = (ctx, id) => ctx.ids?.table?.(id) ?? `datepicker:${ctx.id}:table:${id}`;
  var getContentId3 = (ctx) => ctx.ids?.content ?? `datepicker:${ctx.id}:content`;
  var getCellTriggerId = (ctx, id) => ctx.ids?.cellTrigger?.(id) ?? `datepicker:${ctx.id}:cell-trigger:${id}`;
  var getPrevTriggerId = (ctx, view) => ctx.ids?.prevTrigger?.(view) ?? `datepicker:${ctx.id}:prev:${view}`;
  var getNextTriggerId = (ctx, view) => ctx.ids?.nextTrigger?.(view) ?? `datepicker:${ctx.id}:next:${view}`;
  var getViewTriggerId = (ctx, view) => ctx.ids?.viewTrigger?.(view) ?? `datepicker:${ctx.id}:view:${view}`;
  var getClearTriggerId2 = (ctx) => ctx.ids?.clearTrigger ?? `datepicker:${ctx.id}:clear`;
  var getControlId2 = (ctx) => ctx.ids?.control ?? `datepicker:${ctx.id}:control`;
  var getInputId2 = (ctx, index) => ctx.ids?.input?.(index) ?? `datepicker:${ctx.id}:input:${index}`;
  var getTriggerId3 = (ctx) => ctx.ids?.trigger ?? `datepicker:${ctx.id}:trigger`;
  var getPositionerId3 = (ctx) => ctx.ids?.positioner ?? `datepicker:${ctx.id}:positioner`;
  var getMonthSelectId = (ctx) => ctx.ids?.monthSelect ?? `datepicker:${ctx.id}:month-select`;
  var getYearSelectId = (ctx) => ctx.ids?.yearSelect ?? `datepicker:${ctx.id}:year-select`;
  var getFocusedCell = (ctx, view) => query(getContentEl3(ctx), `[data-part=table-cell-trigger][data-view=${view}][data-focus]:not([data-outside-range])`);
  var getTriggerEl3 = (ctx) => ctx.getById(getTriggerId3(ctx));
  var getContentEl3 = (ctx) => ctx.getById(getContentId3(ctx));
  var getInputEls = (ctx) => queryAll(getControlEl2(ctx), `[data-part=input]`);
  var getYearSelectEl = (ctx) => ctx.getById(getYearSelectId(ctx));
  var getMonthSelectEl = (ctx) => ctx.getById(getMonthSelectId(ctx));
  var getClearTriggerEl2 = (ctx) => ctx.getById(getClearTriggerId2(ctx));
  var getPositionerEl3 = (ctx) => ctx.getById(getPositionerId3(ctx));
  var getControlEl2 = (ctx) => ctx.getById(getControlId2(ctx));
  var focusInputEl2 = (ctx) => {
    const inputEls = getInputEls(ctx);
    if (inputEls.length === 0) {
      getTriggerEl3(ctx)?.focus({ preventScroll: true });
      return;
    }
    const lastIndexWithValue = inputEls.findLastIndex((inputEl2) => inputEl2.value !== "");
    const inputEl = inputEls[Math.max(lastIndexWithValue, 0)];
    inputEl?.focus({ preventScroll: true });
    inputEl?.setSelectionRange(inputEl.value.length, inputEl.value.length);
  };

  // node_modules/@zag-js/date-picker/dist/date-picker.utils.mjs
  function adjustStartAndEndDate(value) {
    const [startDate, endDate] = value;
    let result;
    if (!startDate || !endDate) result = value;
    else result = startDate.compare(endDate) <= 0 ? value : [endDate, startDate];
    return result;
  }
  function isDateWithinRange(date, value) {
    const [startDate, endDate] = value;
    if (!startDate || !endDate) return false;
    return startDate.compare(date) <= 0 && endDate.compare(date) >= 0;
  }
  function sortDates(values) {
    return values.slice().filter((date) => date != null).sort((a, b) => a.compare(b));
  }
  function getInputPlaceholder(locale, placeholder) {
    return new $12a3c853105e5a70$export$ad991b66133851cf(locale).formatToParts(/* @__PURE__ */ new Date()).map((item) => placeholder[item.type] ?? item.value).join("");
  }
  var isValidDate = (value) => {
    return !Number.isNaN(value.day) && !Number.isNaN(value.month) && !Number.isNaN(value.year);
  };
  var defaultTranslations2 = {
    dayCell(state2) {
      if (state2.unavailable) return `Not available. ${state2.valueText}`;
      if (state2.firstInRange) return `Starting range from ${state2.valueText}`;
      if (state2.lastInRange) return `Range ending at ${state2.valueText}`;
      if (state2.inRange) return `In range. ${state2.valueText}`;
      if (state2.selected) return `Selected date. ${state2.valueText}`;
      return `Choose ${state2.valueText}`;
    },
    trigger(open) {
      return open ? "Close calendar" : "Open calendar";
    },
    viewTrigger(view, nextView) {
      if (!nextView) return `${view} view`;
      return `Switch to ${nextView} view`;
    },
    presetTrigger(value) {
      const [start = "", end = ""] = value;
      return `select ${start} to ${end}`;
    },
    prevTrigger(view) {
      return match(view, {
        year: "Switch to previous decade",
        month: "Switch to previous year",
        day: "Switch to previous month"
      });
    },
    nextTrigger(view) {
      return match(view, {
        year: "Switch to next decade",
        month: "Switch to next year",
        day: "Switch to next month"
      });
    },
    placeholder() {
      return {
        day: "dd",
        month: "mm",
        year: "yyyy"
      };
    },
    content: "calendar",
    monthSelect: "Select month",
    yearSelect: "Select year",
    clearTrigger: "Clear selected dates",
    weekColumnHeader: "Wk",
    weekNumberCell(weekNumber) {
      return `Week ${weekNumber}`;
    }
  };
  function viewToNumber(view, fallback2) {
    if (!view) return fallback2 || 0;
    return view === "day" ? 0 : view === "month" ? 1 : 2;
  }
  function viewNumberToView(viewNumber) {
    return viewNumber === 0 ? "day" : viewNumber === 1 ? "month" : "year";
  }
  function clampView(view, minView, maxView) {
    return viewNumberToView(clampValue(viewToNumber(view, 0), viewToNumber(minView, 0), viewToNumber(maxView, 2)));
  }
  function isAboveMinView(view, minView) {
    return viewToNumber(view, 0) > viewToNumber(minView, 0);
  }
  function isBelowMinView(view, minView) {
    return viewToNumber(view, 0) < viewToNumber(minView, 0);
  }
  function getNextView(view, minView, maxView) {
    return clampView(viewNumberToView(viewToNumber(view, 0) + 1), minView, maxView);
  }
  function getPreviousView(view, minView, maxView) {
    return clampView(viewNumberToView(viewToNumber(view, 0) - 1), minView, maxView);
  }
  var views = [
    "day",
    "month",
    "year"
  ];
  function eachView(cb) {
    views.forEach((view) => cb(view));
  }
  var getVisibleRangeText = memo((opts) => [
    opts.view,
    opts.startValue.toString(),
    opts.endValue.toString(),
    opts.locale,
    opts.timeZone,
    opts.selectionMode
  ], ([view], opts) => {
    const { startValue, endValue, locale, timeZone, selectionMode } = opts;
    if (view === "year") {
      const years = getDecadeRange(startValue.year);
      const start2 = years.at(0).toString();
      const end2 = years.at(-1).toString();
      return {
        start: start2,
        end: end2,
        formatted: `${start2} - ${end2}`
      };
    }
    if (view === "month") {
      const formatter2 = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
        year: "numeric",
        timeZone,
        calendar: startValue.calendar.identifier
      });
      const start2 = formatter2.format(startValue.toDate(timeZone));
      const end2 = formatter2.format(endValue.toDate(timeZone));
      return {
        start: start2,
        end: end2,
        formatted: selectionMode === "range" ? `${start2} - ${end2}` : start2
      };
    }
    const formatter = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
      month: "long",
      year: "numeric",
      timeZone,
      calendar: startValue.calendar.identifier
    });
    const start = formatter.format(startValue.toDate(timeZone));
    const end = formatter.format(endValue.toDate(timeZone));
    return {
      start,
      end,
      formatted: selectionMode === "range" ? `${start} - ${end}` : start
    };
  });

  // node_modules/@zag-js/date-picker/dist/date-picker.connect.mjs
  function connect3(service, normalize) {
    const { state: state2, context, prop, send, computed, scope } = service;
    const startValue = context.get("startValue");
    const endValue = computed("endValue");
    const selectedValue = context.get("value");
    const focusedValue = context.get("focusedValue");
    const hoveredValue = context.get("hoveredValue");
    const hoveredRangeValue = hoveredValue ? adjustStartAndEndDate([selectedValue[0], hoveredValue]) : [];
    const disabled = Boolean(prop("disabled"));
    const readOnly = Boolean(prop("readOnly"));
    const invalid = Boolean(prop("invalid"));
    const interactive = computed("isInteractive");
    const empty = selectedValue.length === 0;
    const min3 = prop("min");
    const max3 = prop("max");
    const locale = prop("locale");
    const timeZone = prop("timeZone");
    const startOfWeek = prop("startOfWeek");
    const focused = state2.matches("focused");
    const open = state2.matches("open");
    const isRangePicker = prop("selectionMode") === "range";
    const isMultiPicker = prop("selectionMode") === "multiple";
    const isDateUnavailableFn = prop("isDateUnavailable");
    const maxSelectedDates = prop("maxSelectedDates");
    const isMaxSelected = isMultiPicker && maxSelectedDates != null && selectedValue.length >= maxSelectedDates;
    const currentPlacement = context.get("currentPlacement");
    const currentPlacementSide = currentPlacement ? getPlacementSide(currentPlacement) : void 0;
    const popperStyles = getPlacementStyles({
      ...prop("positioning"),
      placement: currentPlacement
    });
    const separator = getLocaleSeparator(locale);
    const translations = mergeWithDefault(defaultTranslations2, prop("translations"));
    function getMonthWeeks(from = startValue) {
      const numOfWeeks = prop("fixedWeeks") ? 6 : void 0;
      return getMonthDays(from, locale, numOfWeeks, startOfWeek);
    }
    function getMonths(props = {}) {
      const { format } = props;
      return getMonthNames(locale, format, focusedValue).map((label, index) => {
        const value = index + 1;
        const dateValue = focusedValue.set({ month: value });
        return {
          label,
          value,
          disabled: isDateOutsideRange(dateValue, min3, max3)
        };
      });
    }
    function getYears() {
      const defaultRange = getDefaultYearRange(focusedValue, min3, max3);
      return getYearsRange(defaultRange).map((year) => ({
        label: year.toString(),
        value: year,
        disabled: !isValueWithinRange(year, min3?.year, max3?.year)
      }));
    }
    function isUnavailable(date) {
      return isDateUnavailable(date, isDateUnavailableFn, locale, min3, max3);
    }
    function focusMonth(month) {
      const date = startValue ?? getTodayDate(timeZone, focusedValue.calendar);
      send({
        type: "FOCUS.SET",
        value: date.set({ month })
      });
    }
    function focusYear(year) {
      const date = startValue ?? getTodayDate(timeZone, focusedValue.calendar);
      send({
        type: "FOCUS.SET",
        value: date.set({ year })
      });
    }
    function getYearTableCellState(props) {
      const { value, disabled: disabled2 } = props;
      const dateValue = focusedValue.set({ year: value });
      const isOutsideVisibleRange = !getDecadeRange(startValue.year).includes(value);
      const isWithinMinMax = isValueWithinRange(value, min3?.year, max3?.year);
      const isInSelectedRange = isRangePicker && isDateWithinRange(dateValue, selectedValue);
      const isFirstInSelectedRange = isRangePicker && selectedValue[0] && $ad063034c8620db8$export$ea840f5a6dda8147(dateValue, selectedValue[0]);
      const isLastInSelectedRange = isRangePicker && selectedValue[1] && $ad063034c8620db8$export$ea840f5a6dda8147(dateValue, selectedValue[1]);
      const hasHoveredRange = isRangePicker && hoveredRangeValue.length > 0;
      const isInHoveredRange = hasHoveredRange && isDateWithinRange(dateValue, hoveredRangeValue);
      const isFirstInHoveredRange = hasHoveredRange && hoveredRangeValue[0] && $ad063034c8620db8$export$ea840f5a6dda8147(dateValue, hoveredRangeValue[0]);
      const isLastInHoveredRange = hasHoveredRange && hoveredRangeValue[1] && $ad063034c8620db8$export$ea840f5a6dda8147(dateValue, hoveredRangeValue[1]);
      const cellState = {
        focused: focusedValue.year === props.value,
        selectable: isWithinMinMax,
        outsideRange: isOutsideVisibleRange,
        selected: !!selectedValue.find((date) => date && date.year === value),
        valueText: value.toString(),
        inRange: isInSelectedRange || isInHoveredRange,
        firstInRange: !!isFirstInSelectedRange,
        lastInRange: !!isLastInSelectedRange,
        inHoveredRange: !!isInHoveredRange,
        firstInHoveredRange: !!isFirstInHoveredRange,
        lastInHoveredRange: !!isLastInHoveredRange,
        value: dateValue,
        get disabled() {
          return disabled2 || !cellState.selectable;
        }
      };
      return cellState;
    }
    function getMonthTableCellState(props) {
      const { value, disabled: disabled2 } = props;
      const dateValue = focusedValue.set({ month: value });
      const formatter = getMonthFormatter(locale, timeZone, focusedValue);
      const isInSelectedRange = isRangePicker && isDateWithinRange(dateValue, selectedValue);
      const isFirstInSelectedRange = isRangePicker && selectedValue[0] && $ad063034c8620db8$export$5a8da0c44a3afdf2(dateValue, selectedValue[0]);
      const isLastInSelectedRange = isRangePicker && selectedValue[1] && $ad063034c8620db8$export$5a8da0c44a3afdf2(dateValue, selectedValue[1]);
      const hasHoveredRange = isRangePicker && hoveredRangeValue.length > 0;
      const isInHoveredRange = hasHoveredRange && isDateWithinRange(dateValue, hoveredRangeValue);
      const isFirstInHoveredRange = hasHoveredRange && hoveredRangeValue[0] && $ad063034c8620db8$export$5a8da0c44a3afdf2(dateValue, hoveredRangeValue[0]);
      const isLastInHoveredRange = hasHoveredRange && hoveredRangeValue[1] && $ad063034c8620db8$export$5a8da0c44a3afdf2(dateValue, hoveredRangeValue[1]);
      const cellState = {
        focused: focusedValue.month === props.value,
        selectable: !isDateOutsideRange(dateValue, min3, max3),
        selected: !!selectedValue.find((date) => date && date.month === value && date.year === focusedValue.year),
        valueText: formatter.format(dateValue.toDate(timeZone)),
        inRange: isInSelectedRange || isInHoveredRange,
        firstInRange: !!isFirstInSelectedRange,
        lastInRange: !!isLastInSelectedRange,
        inHoveredRange: !!isInHoveredRange,
        firstInHoveredRange: !!isFirstInHoveredRange,
        lastInHoveredRange: !!isLastInHoveredRange,
        outsideRange: false,
        value: dateValue,
        get disabled() {
          return disabled2 || !cellState.selectable;
        }
      };
      return cellState;
    }
    function getDayTableCellState(props) {
      const { value, disabled: disabled2, visibleRange = computed("visibleRange") } = props;
      const formatter = getDayFormatter(locale, timeZone, focusedValue);
      const unitDuration = getUnitDuration(computed("visibleDuration"));
      const outsideDaySelectable = prop("outsideDaySelectable");
      const end = visibleRange.start.add(unitDuration).subtract({ days: 1 });
      const isOutsideRange = isDateOutsideRange(value, visibleRange.start, end);
      const isInSelectedRange = isRangePicker && isDateWithinRange(value, selectedValue);
      const isFirstInSelectedRange = isRangePicker && selectedValue[0] && $ad063034c8620db8$export$ea39ec197993aef0(value, selectedValue[0]);
      const isLastInSelectedRange = isRangePicker && selectedValue[1] && $ad063034c8620db8$export$ea39ec197993aef0(value, selectedValue[1]);
      const hasHoveredRange = isRangePicker && hoveredRangeValue.length > 0;
      const isInHoveredRange = hasHoveredRange && isDateWithinRange(value, hoveredRangeValue);
      const isFirstInHoveredRange = hasHoveredRange && hoveredRangeValue[0] && $ad063034c8620db8$export$ea39ec197993aef0(value, hoveredRangeValue[0]);
      const isLastInHoveredRange = hasHoveredRange && hoveredRangeValue[1] && $ad063034c8620db8$export$ea39ec197993aef0(value, hoveredRangeValue[1]);
      const isSelected = selectedValue.some((date) => date != null && $ad063034c8620db8$export$ea39ec197993aef0(value, date));
      const cellState = {
        invalid: isDateOutsideRange(value, min3, max3),
        disabled: disabled2 || !outsideDaySelectable && isOutsideRange || isDateOutsideRange(value, min3, max3) || isMaxSelected && !isSelected,
        selected: isSelected,
        unavailable: isDateUnavailable(value, isDateUnavailableFn, locale, min3, max3) && !disabled2,
        outsideRange: isOutsideRange,
        today: $ad063034c8620db8$export$629b0a497aa65267(value, timeZone),
        weekend: $ad063034c8620db8$export$618d60ea299da42(value, locale),
        value,
        valueText: formatter.format(value.toDate(timeZone)),
        get focused() {
          return focusedValue != null && $ad063034c8620db8$export$ea39ec197993aef0(value, focusedValue) && (!cellState.outsideRange || outsideDaySelectable);
        },
        get selectable() {
          return !cellState.disabled && !cellState.unavailable;
        },
        inRange: isInSelectedRange || isInHoveredRange,
        firstInRange: isFirstInSelectedRange,
        lastInRange: isLastInSelectedRange,
        inHoveredRange: isInHoveredRange,
        firstInHoveredRange: isFirstInHoveredRange,
        lastInHoveredRange: isLastInHoveredRange
      };
      return cellState;
    }
    function getTableId$1(props) {
      const { view = "day", id } = props;
      return [view, id].filter(Boolean).join(" ");
    }
    return {
      focused,
      open,
      disabled,
      invalid,
      readOnly,
      inline: !!prop("inline"),
      numOfMonths: prop("numOfMonths"),
      showWeekNumbers: !!prop("showWeekNumbers"),
      selectionMode: prop("selectionMode"),
      maxSelectedDates,
      isMaxSelected,
      view: context.get("view"),
      getRangePresetValue(preset) {
        return getDateRangePreset(preset, locale, timeZone, startOfWeek);
      },
      getWeekNumber(week) {
        const firstDay = week[0];
        return firstDay ? getWeekOfYear(firstDay, locale) : 0;
      },
      getDaysInWeek(week, from = startValue) {
        return getDaysInWeek(week, from, locale, startOfWeek);
      },
      getOffset(duration) {
        const from = startValue.add(duration);
        const end = endValue.add(duration);
        const formatter = getMonthFormatter(locale, timeZone, focusedValue);
        return {
          visibleRange: {
            start: from,
            end
          },
          weeks: getMonthWeeks(from),
          visibleRangeText: {
            start: formatter.format(from.toDate(timeZone)),
            end: formatter.format(end.toDate(timeZone))
          }
        };
      },
      getMonthWeeks,
      isUnavailable,
      weeks: getMonthWeeks(),
      weekDays: getWeekDays(startValue, startOfWeek, timeZone, locale),
      visibleRangeText: computed("visibleRangeText"),
      value: selectedValue,
      valueAsDate: selectedValue.filter((date) => date != null).map((date) => date.toDate(timeZone)),
      valueAsString: computed("valueAsString"),
      focusedValue,
      focusedValueAsDate: focusedValue?.toDate(timeZone),
      focusedValueAsString: prop("format")(focusedValue, {
        locale,
        timeZone
      }),
      visibleRange: computed("visibleRange"),
      selectToday() {
        const value = constrainValue(getTodayDate(timeZone, focusedValue.calendar), min3, max3);
        send({
          type: "VALUE.SET",
          value: [value]
        });
      },
      setValue(values) {
        const computedValue = values.map((date) => constrainValue(date, min3, max3));
        send({
          type: "VALUE.SET",
          value: computedValue
        });
      },
      setTime(time, index = 0) {
        const values = Array.from(selectedValue);
        let dateValue = values[index];
        if (!dateValue) return;
        if (!("hour" in dateValue)) dateValue = $d07e34cce18680fd$export$b21e0b124e224484(dateValue);
        dateValue = dateValue.set({
          hour: time.hour ?? ("hour" in dateValue ? dateValue.hour : 0),
          minute: time.minute ?? ("minute" in dateValue ? dateValue.minute : 0),
          second: time.second ?? ("second" in dateValue ? dateValue.second : 0),
          millisecond: time.millisecond ?? ("millisecond" in dateValue ? dateValue.millisecond : 0)
        });
        values[index] = constrainValue(dateValue, min3, max3);
        send({
          type: "VALUE.SET",
          value: values
        });
      },
      clearValue(options = {}) {
        const { focus = true } = options;
        send({
          type: "VALUE.CLEAR",
          focus
        });
      },
      setFocusedValue(value) {
        send({
          type: "FOCUS.SET",
          value
        });
      },
      setOpen(nextOpen) {
        if (prop("inline")) return;
        send({
          type: nextOpen ? "OPEN" : "CLOSE",
          replaces: "open"
        });
      },
      focusMonth,
      focusYear,
      getYears,
      getMonths,
      getYearsGrid(props = {}) {
        const { columns = 1 } = props;
        const years = getDecadeRange(startValue.year).map((year) => ({
          label: year.toString(),
          value: year,
          disabled: !isValueWithinRange(year, min3?.year, max3?.year)
        }));
        return chunk(years, columns);
      },
      getDecade() {
        const years = getDecadeRange(startValue.year);
        return {
          start: years.at(0),
          end: years.at(-1)
        };
      },
      getMonthsGrid(props = {}) {
        const { columns = 1, format } = props;
        return chunk(getMonths({ format }), columns);
      },
      format(value, opts = {
        month: "long",
        year: "numeric"
      }) {
        return new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
          timeZone,
          ...opts,
          calendar: value.calendar.identifier
        }).format(value.toDate(timeZone));
      },
      setView(view) {
        send({
          type: "VIEW.SET",
          view
        });
      },
      goToNext() {
        send({
          type: "GOTO.NEXT",
          view: context.get("view")
        });
      },
      goToPrev() {
        send({
          type: "GOTO.PREV",
          view: context.get("view")
        });
      },
      getRootProps() {
        return normalize.element({
          ...parts3.root.attrs,
          dir: prop("dir"),
          id: getRootId2(scope),
          "data-state": open ? "open" : "closed",
          "data-disabled": dataAttr(disabled),
          "data-readonly": dataAttr(readOnly),
          "data-empty": dataAttr(empty)
        });
      },
      getLabelProps(props = {}) {
        const { index = 0 } = props;
        return normalize.label({
          ...parts3.label.attrs,
          id: getLabelId2(scope, index),
          dir: prop("dir"),
          htmlFor: getInputId2(scope, index),
          "data-state": open ? "open" : "closed",
          "data-index": index,
          "data-disabled": dataAttr(disabled),
          "data-readonly": dataAttr(readOnly),
          "data-invalid": dataAttr(invalid)
        });
      },
      getControlProps() {
        return normalize.element({
          ...parts3.control.attrs,
          dir: prop("dir"),
          id: getControlId2(scope),
          "data-disabled": dataAttr(disabled),
          "data-placeholder-shown": dataAttr(empty),
          "data-invalid": dataAttr(invalid)
        });
      },
      getRangeTextProps() {
        return normalize.element({
          ...parts3.rangeText.attrs,
          dir: prop("dir")
        });
      },
      getContentProps() {
        return normalize.element({
          ...parts3.content.attrs,
          hidden: !open,
          dir: prop("dir"),
          "data-state": open ? "open" : "closed",
          "data-placement": currentPlacement,
          "data-side": currentPlacementSide,
          "data-inline": dataAttr(prop("inline")),
          id: getContentId3(scope),
          tabIndex: -1,
          role: "application",
          "aria-label": translations.content
        });
      },
      getTableProps(props = {}) {
        const { view = "day", columns = view === "day" ? 7 : 4 } = props;
        const uid = getTableId$1(props);
        return normalize.element({
          ...parts3.table.attrs,
          role: "grid",
          "data-columns": columns,
          "aria-label": computed("visibleRangeText").formatted,
          id: getTableId(scope, uid),
          "aria-readonly": ariaAttr(readOnly),
          "aria-disabled": ariaAttr(disabled),
          "aria-multiselectable": ariaAttr(prop("selectionMode") !== "single"),
          "data-view": view,
          dir: prop("dir"),
          tabIndex: -1,
          onKeyDown(event) {
            if (event.defaultPrevented) return;
            if (disabled) return;
            const keyMap2 = {
              Enter() {
                if (!interactive) return;
                if (view === "day" && isUnavailable(focusedValue)) return;
                if (view === "month") {
                  if (!getMonthTableCellState({ value: focusedValue.month }).selectable) return;
                }
                if (view === "year") {
                  if (!getYearTableCellState({ value: focusedValue.year }).selectable) return;
                }
                send({
                  type: "TABLE.ENTER",
                  view,
                  columns,
                  focus: true
                });
              },
              Space(event2) {
                keyMap2.Enter?.(event2);
              },
              ArrowLeft() {
                send({
                  type: "TABLE.ARROW_LEFT",
                  view,
                  columns,
                  focus: true
                });
              },
              ArrowRight() {
                send({
                  type: "TABLE.ARROW_RIGHT",
                  view,
                  columns,
                  focus: true
                });
              },
              ArrowUp() {
                send({
                  type: "TABLE.ARROW_UP",
                  view,
                  columns,
                  focus: true
                });
              },
              ArrowDown() {
                send({
                  type: "TABLE.ARROW_DOWN",
                  view,
                  columns,
                  focus: true
                });
              },
              PageUp(event2) {
                send({
                  type: "TABLE.PAGE_UP",
                  larger: event2.shiftKey,
                  view,
                  columns,
                  focus: true
                });
              },
              PageDown(event2) {
                send({
                  type: "TABLE.PAGE_DOWN",
                  larger: event2.shiftKey,
                  view,
                  columns,
                  focus: true
                });
              },
              Home() {
                send({
                  type: "TABLE.HOME",
                  view,
                  columns,
                  focus: true
                });
              },
              End() {
                send({
                  type: "TABLE.END",
                  view,
                  columns,
                  focus: true
                });
              }
            };
            const exec = keyMap2[getEventKey(event, { dir: prop("dir") })];
            if (exec) {
              exec(event);
              event.preventDefault();
              event.stopPropagation();
            }
          },
          onPointerLeave() {
            send({ type: "TABLE.POINTER_LEAVE" });
          },
          onPointerDown() {
            send({
              type: "TABLE.POINTER_DOWN",
              view
            });
          },
          onPointerUp() {
            send({
              type: "TABLE.POINTER_UP",
              view
            });
          }
        });
      },
      getTableHeadProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.tableHead.attrs,
          "aria-hidden": true,
          dir: prop("dir"),
          "data-view": view,
          "data-disabled": dataAttr(disabled)
        });
      },
      getTableHeaderProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.tableHeader.attrs,
          dir: prop("dir"),
          "data-view": view,
          "data-disabled": dataAttr(disabled)
        });
      },
      getTableBodyProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.tableBody.attrs,
          "data-view": view,
          "data-disabled": dataAttr(disabled)
        });
      },
      getTableRowProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.tableRow.attrs,
          "aria-disabled": ariaAttr(disabled),
          "data-disabled": dataAttr(disabled),
          "data-view": view
        });
      },
      getWeekNumberHeaderCellProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.tableCell.attrs,
          scope: "col",
          "aria-label": translations.weekColumnHeader,
          "data-view": view,
          "data-type": "week-number",
          "data-disabled": dataAttr(disabled)
        });
      },
      getWeekNumberCellProps(props) {
        const { weekIndex, week } = props;
        const weekNumber = week[0] ? getWeekOfYear(week[0], locale) : 0;
        return normalize.element({
          ...parts3.tableCell.attrs,
          role: "rowheader",
          "aria-label": translations.weekNumberCell?.(weekNumber),
          "data-view": "day",
          "data-week-index": weekIndex,
          "data-type": "week-number",
          "data-disabled": dataAttr(disabled)
        });
      },
      getDayTableCellState,
      getDayTableCellProps(props) {
        const { value } = props;
        const cellState = getDayTableCellState(props);
        return normalize.element({
          ...parts3.tableCell.attrs,
          role: "gridcell",
          "aria-disabled": ariaAttr(!cellState.selectable),
          "aria-selected": cellState.selected || cellState.inRange,
          "aria-invalid": ariaAttr(cellState.invalid),
          "aria-current": cellState.today ? "date" : void 0,
          "data-value": value.toString()
        });
      },
      getDayTableCellTriggerProps(props) {
        const { value } = props;
        const cellState = getDayTableCellState(props);
        return normalize.element({
          ...parts3.tableCellTrigger.attrs,
          id: getCellTriggerId(scope, value.toString()),
          role: "button",
          dir: prop("dir"),
          tabIndex: disabled ? -1 : cellState.focused ? 0 : -1,
          "aria-label": translations.dayCell(cellState),
          "aria-disabled": ariaAttr(!cellState.selectable),
          "aria-invalid": ariaAttr(cellState.invalid),
          "data-disabled": dataAttr(!cellState.selectable),
          "data-selectable": dataAttr(cellState.selectable),
          "data-selected": dataAttr(cellState.selected),
          "data-value": value.toString(),
          "data-view": "day",
          "data-today": dataAttr(cellState.today),
          "data-focus": dataAttr(cellState.focused),
          "data-unavailable": dataAttr(cellState.unavailable),
          "data-range-start": dataAttr(cellState.firstInRange),
          "data-range-end": dataAttr(cellState.lastInRange),
          "data-in-range": dataAttr(cellState.inRange),
          "data-outside-range": dataAttr(cellState.outsideRange),
          "data-weekend": dataAttr(cellState.weekend),
          "data-in-hover-range": dataAttr(cellState.inHoveredRange),
          "data-hover-range-start": dataAttr(cellState.firstInHoveredRange),
          "data-hover-range-end": dataAttr(cellState.lastInHoveredRange),
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            if (!cellState.selectable) return;
            send({
              type: "CELL.CLICK",
              cell: "day",
              value
            });
          },
          onPointerMove: isRangePicker ? (event) => {
            if (event.pointerType === "touch") return;
            if (!cellState.selectable) return;
            const focus = !scope.isActiveElement(event.currentTarget);
            if (hoveredValue && $ad063034c8620db8$export$91b62ebf2ba703ee(value, hoveredValue)) return;
            send({
              type: "CELL.POINTER_MOVE",
              cell: "day",
              value,
              focus,
              outsideRange: cellState.outsideRange
            });
          } : void 0
        });
      },
      getMonthTableCellState,
      getMonthTableCellProps(props) {
        const { value, columns } = props;
        const cellState = getMonthTableCellState(props);
        return normalize.element({
          ...parts3.tableCell.attrs,
          dir: prop("dir"),
          colSpan: columns,
          role: "gridcell",
          "aria-selected": ariaAttr(cellState.selected || cellState.inRange),
          "data-selected": dataAttr(cellState.selected),
          "aria-disabled": ariaAttr(!cellState.selectable),
          "data-value": value
        });
      },
      getMonthTableCellTriggerProps(props) {
        const { value } = props;
        const cellState = getMonthTableCellState(props);
        return normalize.element({
          ...parts3.tableCellTrigger.attrs,
          id: getCellTriggerId(scope, value.toString()),
          role: "button",
          dir: prop("dir"),
          tabIndex: disabled ? -1 : cellState.focused ? 0 : -1,
          "aria-label": cellState.valueText,
          "aria-disabled": ariaAttr(!cellState.selectable),
          "data-disabled": dataAttr(!cellState.selectable),
          "data-selectable": dataAttr(cellState.selectable),
          "data-selected": dataAttr(cellState.selected),
          "data-value": value,
          "data-view": "month",
          "data-focus": dataAttr(cellState.focused),
          "data-outside-range": dataAttr(cellState.outsideRange),
          "data-range-start": dataAttr(cellState.firstInRange),
          "data-range-end": dataAttr(cellState.lastInRange),
          "data-in-range": dataAttr(cellState.inRange),
          "data-in-hover-range": dataAttr(cellState.inHoveredRange),
          "data-hover-range-start": dataAttr(cellState.firstInHoveredRange),
          "data-hover-range-end": dataAttr(cellState.lastInHoveredRange),
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            if (!cellState.selectable) return;
            send({
              type: "CELL.CLICK",
              cell: "month",
              value
            });
          },
          onPointerMove: isRangePicker ? (event) => {
            if (event.pointerType === "touch") return;
            if (!cellState.selectable) return;
            const focus = !scope.isActiveElement(event.currentTarget);
            if (hoveredValue && cellState.value && $ad063034c8620db8$export$5a8da0c44a3afdf2(cellState.value, hoveredValue)) return;
            send({
              type: "CELL.POINTER_MOVE",
              cell: "month",
              value: cellState.value,
              focus
            });
          } : void 0
        });
      },
      getYearTableCellState,
      getYearTableCellProps(props) {
        const { value, columns } = props;
        const cellState = getYearTableCellState(props);
        return normalize.element({
          ...parts3.tableCell.attrs,
          dir: prop("dir"),
          colSpan: columns,
          role: "gridcell",
          "aria-selected": ariaAttr(cellState.selected || cellState.inRange),
          "data-selected": dataAttr(cellState.selected),
          "aria-disabled": ariaAttr(!cellState.selectable),
          "data-value": value
        });
      },
      getYearTableCellTriggerProps(props) {
        const { value } = props;
        const cellState = getYearTableCellState(props);
        return normalize.element({
          ...parts3.tableCellTrigger.attrs,
          id: getCellTriggerId(scope, value.toString()),
          role: "button",
          dir: prop("dir"),
          tabIndex: disabled ? -1 : cellState.focused ? 0 : -1,
          "aria-label": cellState.valueText,
          "aria-disabled": ariaAttr(!cellState.selectable),
          "data-disabled": dataAttr(!cellState.selectable),
          "data-selectable": dataAttr(cellState.selectable),
          "data-selected": dataAttr(cellState.selected),
          "data-value": value,
          "data-view": "year",
          "data-focus": dataAttr(cellState.focused),
          "data-outside-range": dataAttr(cellState.outsideRange),
          "data-range-start": dataAttr(cellState.firstInRange),
          "data-range-end": dataAttr(cellState.lastInRange),
          "data-in-range": dataAttr(cellState.inRange),
          "data-in-hover-range": dataAttr(cellState.inHoveredRange),
          "data-hover-range-start": dataAttr(cellState.firstInHoveredRange),
          "data-hover-range-end": dataAttr(cellState.lastInHoveredRange),
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            if (!cellState.selectable) return;
            send({
              type: "CELL.CLICK",
              cell: "year",
              value
            });
          },
          onPointerMove: isRangePicker ? (event) => {
            if (event.pointerType === "touch") return;
            if (!cellState.selectable || cellState.outsideRange) return;
            const focus = !scope.isActiveElement(event.currentTarget);
            if (hoveredValue && cellState.value && $ad063034c8620db8$export$ea840f5a6dda8147(cellState.value, hoveredValue)) return;
            send({
              type: "CELL.POINTER_MOVE",
              cell: "year",
              value: cellState.value,
              focus
            });
          } : void 0
        });
      },
      getNextTriggerProps(props = {}) {
        const { view = "day" } = props;
        const isDisabled = disabled || !computed("isNextVisibleRangeValid");
        return normalize.button({
          ...parts3.nextTrigger.attrs,
          dir: prop("dir"),
          id: getNextTriggerId(scope, view),
          type: "button",
          "aria-label": translations.nextTrigger(view),
          disabled: isDisabled,
          "data-disabled": dataAttr(isDisabled),
          onClick(event) {
            if (event.defaultPrevented) return;
            send({
              type: "GOTO.NEXT",
              view
            });
          }
        });
      },
      getPrevTriggerProps(props = {}) {
        const { view = "day" } = props;
        const isDisabled = disabled || !computed("isPrevVisibleRangeValid");
        return normalize.button({
          ...parts3.prevTrigger.attrs,
          dir: prop("dir"),
          id: getPrevTriggerId(scope, view),
          type: "button",
          "aria-label": translations.prevTrigger(view),
          disabled: isDisabled,
          "data-disabled": dataAttr(isDisabled),
          onClick(event) {
            if (event.defaultPrevented) return;
            send({
              type: "GOTO.PREV",
              view
            });
          }
        });
      },
      getClearTriggerProps() {
        return normalize.button({
          ...parts3.clearTrigger.attrs,
          id: getClearTriggerId2(scope),
          dir: prop("dir"),
          type: "button",
          "aria-label": translations.clearTrigger,
          hidden: !selectedValue.length,
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            send({ type: "VALUE.CLEAR" });
          }
        });
      },
      getTriggerProps() {
        return normalize.button({
          ...parts3.trigger.attrs,
          id: getTriggerId3(scope),
          dir: prop("dir"),
          type: "button",
          "data-placement": currentPlacement,
          "data-side": currentPlacementSide,
          "aria-label": translations.trigger(open),
          "aria-controls": getContentId3(scope),
          "aria-expanded": open,
          "data-state": open ? "open" : "closed",
          "data-placeholder-shown": dataAttr(empty),
          "aria-haspopup": "grid",
          disabled,
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            send({ type: "TRIGGER.CLICK" });
          }
        });
      },
      getViewProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.view.attrs,
          "data-view": view,
          hidden: context.get("view") !== view
        });
      },
      getViewTriggerProps(props = {}) {
        const { view = "day" } = props;
        const nextView = getNextView(view, prop("minView"), prop("maxView"));
        const hasNextView = nextView !== view;
        const isDisabled = disabled || !hasNextView;
        return normalize.button({
          ...parts3.viewTrigger.attrs,
          "data-view": view,
          dir: prop("dir"),
          id: getViewTriggerId(scope, view),
          type: "button",
          disabled: isDisabled,
          "data-disabled": dataAttr(isDisabled),
          "aria-description": hasNextView ? translations.viewTrigger(view, nextView) : void 0,
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            send({
              type: "VIEW.TOGGLE",
              src: "viewTrigger"
            });
          }
        });
      },
      getViewControlProps(props = {}) {
        const { view = "day" } = props;
        return normalize.element({
          ...parts3.viewControl.attrs,
          "data-view": view,
          dir: prop("dir")
        });
      },
      getInputProps(props = {}) {
        const { index = 0, fixOnBlur = true } = props;
        return normalize.input({
          ...parts3.input.attrs,
          id: getInputId2(scope, index),
          autoComplete: "off",
          autoCorrect: "off",
          spellCheck: "false",
          dir: prop("dir"),
          name: prop("name"),
          "data-index": index,
          "data-state": open ? "open" : "closed",
          "data-placeholder-shown": dataAttr(empty),
          readOnly,
          disabled,
          required: prop("required"),
          "aria-invalid": ariaAttr(invalid),
          "data-invalid": dataAttr(invalid),
          placeholder: prop("placeholder") || getInputPlaceholder(locale, translations.placeholder(locale)),
          defaultValue: computed("valueAsString")[index] ?? "",
          onBeforeInput(event) {
            const { data } = getNativeEvent(event);
            if (!isValidCharacter(data, separator, locale)) event.preventDefault();
          },
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!prop("openOnClick")) return;
            if (!interactive) return;
            send({
              type: "OPEN",
              src: "input.click"
            });
          },
          onFocus() {
            send({
              type: "INPUT.FOCUS",
              index
            });
          },
          onBlur(event) {
            const value = event.currentTarget.value.trim();
            send({
              type: "INPUT.BLUR",
              value,
              index,
              fixOnBlur
            });
          },
          onKeyDown(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            const exec = { Enter(event2) {
              if (isComposingEvent(event2)) return;
              if (isUnavailable(focusedValue)) return;
              if (event2.currentTarget.value.trim() === "") return;
              send({
                type: "INPUT.ENTER",
                value: event2.currentTarget.value,
                index
              });
            } }[event.key];
            if (exec) {
              exec(event);
              event.preventDefault();
            }
          },
          onInput(event) {
            const value = event.currentTarget.value;
            send({
              type: "INPUT.CHANGE",
              value: ensureValidCharacters(value, separator, locale),
              index
            });
          }
        });
      },
      getMonthSelectProps() {
        return normalize.select({
          ...parts3.monthSelect.attrs,
          id: getMonthSelectId(scope),
          "aria-label": translations.monthSelect,
          disabled,
          dir: prop("dir"),
          defaultValue: startValue.month,
          onChange(event) {
            focusMonth(Number(event.currentTarget.value));
          }
        });
      },
      getYearSelectProps() {
        return normalize.select({
          ...parts3.yearSelect.attrs,
          id: getYearSelectId(scope),
          disabled,
          "aria-label": translations.yearSelect,
          dir: prop("dir"),
          defaultValue: startValue.year,
          onChange(event) {
            focusYear(Number(event.currentTarget.value));
          }
        });
      },
      getPositionerProps() {
        return normalize.element({
          id: getPositionerId3(scope),
          ...parts3.positioner.attrs,
          dir: prop("dir"),
          style: popperStyles.floating
        });
      },
      getPresetTriggerProps(props) {
        const value = Array.isArray(props.value) ? props.value : getDateRangePreset(props.value, locale, timeZone, startOfWeek);
        const formatter = new $12a3c853105e5a70$export$ad991b66133851cf(locale, {
          timeZone,
          dateStyle: "long",
          calendar: focusedValue.calendar.identifier
        });
        const valueAsString = value.filter((item) => item != null).map((item) => formatter.format(item.toDate(timeZone)));
        return normalize.button({
          ...parts3.presetTrigger.attrs,
          "aria-label": translations.presetTrigger(valueAsString),
          type: "button",
          onClick(event) {
            if (event.defaultPrevented) return;
            if (!interactive) return;
            send({
              type: "PRESET.CLICK",
              value
            });
          }
        });
      }
    };
  }

  // node_modules/@zag-js/date-picker/dist/date-picker.machine.mjs
  var { and: and2 } = createGuards();
  function isDateArrayEqual(a, b) {
    if (a?.length !== b?.length) return false;
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) if (!isDateEqual(a[i], b[i])) return false;
    return true;
  }
  function getValueAsString(value, prop) {
    return value.map((date) => {
      if (date == null) return "";
      return prop("format")(date, {
        locale: prop("locale"),
        timeZone: prop("timeZone")
      });
    });
  }
  var machine3 = createMachine({
    props({ props }) {
      const locale = props.locale || "en-US";
      const timeZone = props.timeZone || "UTC";
      const selectionMode = props.selectionMode || "single";
      const numOfMonths = props.numOfMonths || 1;
      let calendar;
      if (props.createCalendar) {
        const calendarId = new Intl.DateTimeFormat(locale).resolvedOptions().calendar;
        if (calendarId !== "gregory" && calendarId !== "iso8601") calendar = props.createCalendar(calendarId);
      }
      const toTargetCalendar = (date) => {
        if (!calendar) return date;
        if (date.calendar.identifier === calendar.identifier) return date;
        return $d07e34cce18680fd$export$b4a036af3fc0b032(date, calendar);
      };
      const defaultValue = props.defaultValue ? sortDates(props.defaultValue).map((date) => constrainValue(toTargetCalendar(date), props.min, props.max)) : void 0;
      const value = props.value ? sortDates(props.value).map((date) => constrainValue(toTargetCalendar(date), props.min, props.max)) : void 0;
      let focusedValue = props.focusedValue || props.defaultFocusedValue || value?.[0] || defaultValue?.[0] || getTodayDate(timeZone, calendar);
      focusedValue = constrainValue(toTargetCalendar(focusedValue), props.min, props.max);
      const minView = props.minView || "day";
      const maxView = props.maxView || "year";
      const defaultView = clampView(props.defaultView || props.view || minView, minView, maxView);
      return {
        locale,
        numOfMonths,
        timeZone,
        selectionMode,
        minView,
        maxView,
        outsideDaySelectable: false,
        closeOnSelect: true,
        format(date, { locale: locale2, timeZone: timeZone2 }) {
          return new $12a3c853105e5a70$export$ad991b66133851cf(locale2, {
            timeZone: timeZone2,
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            calendar: calendar?.identifier
          }).format(date.toDate(timeZone2));
        },
        parse(value2, { locale: locale2, timeZone: timeZone2 }) {
          return parseDateString(value2, locale2, timeZone2);
        },
        ...props,
        focusedValue: typeof props.focusedValue === "undefined" ? void 0 : focusedValue,
        defaultFocusedValue: focusedValue,
        value,
        defaultValue: defaultValue ?? [],
        defaultView,
        positioning: {
          placement: "bottom",
          ...props.positioning
        }
      };
    },
    initialState({ prop }) {
      return prop("inline") || (prop("open") ?? prop("defaultOpen")) ? "open" : "idle";
    },
    refs() {
      return { announcer: void 0 };
    },
    context({ prop, bindable: bindable2, getContext }) {
      return {
        focusedValue: bindable2(() => ({
          defaultValue: prop("defaultFocusedValue"),
          value: prop("focusedValue"),
          isEqual: isDateEqual,
          hash: (v) => v.toString(),
          sync: true,
          onChange(focusedValue) {
            const context = getContext();
            const view = context.get("view");
            const value = context.get("value");
            const valueAsString = getValueAsString(value, prop);
            prop("onFocusChange")?.({
              value,
              valueAsString,
              view,
              focusedValue
            });
          }
        })),
        value: bindable2(() => ({
          defaultValue: prop("defaultValue"),
          value: prop("value"),
          isEqual: isDateArrayEqual,
          hash: (v) => v.map((date) => date?.toString() ?? "").join(","),
          onChange(value) {
            const context = getContext();
            const valueAsString = getValueAsString(value, prop);
            prop("onValueChange")?.({
              value,
              valueAsString,
              view: context.get("view")
            });
          }
        })),
        inputValue: bindable2(() => ({
          defaultValue: {
            index: 0,
            value: ""
          },
          isEqual: (a, b) => a.index === b?.index && a.value === b?.value,
          hash: (a) => `${a.index}:${a.value}`
        })),
        activeIndex: bindable2(() => ({
          defaultValue: 0,
          sync: true
        })),
        hoveredValue: bindable2(() => ({
          defaultValue: null,
          isEqual: isDateEqual
        })),
        view: bindable2(() => ({
          defaultValue: prop("defaultView"),
          value: prop("view"),
          onChange(value) {
            prop("onViewChange")?.({ view: value });
          }
        })),
        startValue: bindable2(() => {
          const focusedValue = prop("focusedValue") || prop("defaultFocusedValue");
          return {
            defaultValue: alignDate(focusedValue, "start", { months: prop("numOfMonths") }, prop("locale")),
            isEqual: isDateEqual,
            hash: (v) => v.toString()
          };
        }),
        currentPlacement: bindable2(() => ({ defaultValue: void 0 })),
        restoreFocus: bindable2(() => ({ defaultValue: false }))
      };
    },
    computed: {
      isInteractive: ({ prop }) => !prop("disabled") && !prop("readOnly"),
      visibleDuration: ({ prop }) => ({ months: prop("numOfMonths") }),
      endValue: ({ context, computed }) => getEndDate(context.get("startValue"), computed("visibleDuration")),
      visibleRange: ({ context, computed }) => ({
        start: context.get("startValue"),
        end: computed("endValue")
      }),
      visibleRangeText: ({ context, prop, computed }) => getVisibleRangeText({
        view: context.get("view"),
        startValue: context.get("startValue"),
        endValue: computed("endValue"),
        locale: prop("locale"),
        timeZone: prop("timeZone"),
        selectionMode: prop("selectionMode")
      }),
      isPrevVisibleRangeValid: ({ context, prop }) => !isPreviousRangeInvalid(context.get("startValue"), prop("min"), prop("max")),
      isNextVisibleRangeValid: ({ prop, computed }) => !isNextRangeInvalid(computed("endValue"), prop("min"), prop("max")),
      valueAsString: ({ context, prop }) => getValueAsString(context.get("value"), prop)
    },
    effects: ["setupLiveRegion"],
    watch({ track, prop, context, action, computed }) {
      track([() => prop("locale")], () => {
        action(["setStartValue", "syncInputElement"]);
      });
      track([() => context.hash("focusedValue")], () => {
        action([
          "setStartValue",
          "focusActiveCellIfNeeded",
          "setHoveredValueIfKeyboard"
        ]);
      });
      track([() => context.hash("startValue")], () => {
        action([
          "syncMonthSelectElement",
          "syncYearSelectElement",
          "invokeOnVisibleRangeChange"
        ]);
      });
      track([() => context.hash("inputValue")], () => {
        action(["syncInputValue"]);
      });
      track([() => context.hash("value")], () => {
        action(["syncInputElement"]);
      });
      track([() => computed("valueAsString").toString()], () => {
        action(["announceValueText"]);
      });
      track([() => context.get("view")], () => {
        action(["focusActiveCell"]);
      });
      track([() => prop("open")], () => {
        action(["toggleVisibility"]);
      });
    },
    on: {
      "VALUE.SET": { actions: ["setDateValue", "setFocusedDate"] },
      "VIEW.SET": { actions: ["setView"] },
      "FOCUS.SET": { actions: ["setFocusedDate"] },
      "VALUE.CLEAR": { actions: [
        "clearDateValue",
        "clearFocusedDate",
        "setActiveIndexToStart",
        "clearHoveredDate",
        "focusFirstInputElement"
      ] },
      "INPUT.CHANGE": [{
        guard: "isInputValueEmpty",
        actions: [
          "setInputValue",
          "clearDateValue",
          "clearFocusedDate"
        ]
      }, { actions: ["setInputValue", "focusParsedDate"] }],
      "INPUT.ENTER": { actions: ["focusParsedDate", "selectFocusedDate"] },
      "INPUT.FOCUS": { actions: ["setActiveIndex"] },
      "INPUT.BLUR": [{
        guard: "shouldFixOnBlur",
        actions: ["setActiveIndexToStart", "selectParsedDate"]
      }, { actions: ["setActiveIndexToStart"] }],
      "PRESET.CLICK": [{
        guard: "isOpenControlled",
        actions: [
          "setDateValue",
          "setFocusedDate",
          "invokeOnClose"
        ]
      }, {
        target: "focused",
        actions: [
          "setDateValue",
          "setFocusedDate",
          "focusInputElement"
        ]
      }],
      "GOTO.NEXT": [
        {
          guard: "isYearView",
          actions: ["focusNextDecade", "announceVisibleRange"]
        },
        {
          guard: "isMonthView",
          actions: ["focusNextYear", "announceVisibleRange"]
        },
        { actions: ["focusNextPage"] }
      ],
      "GOTO.PREV": [
        {
          guard: "isYearView",
          actions: ["focusPreviousDecade", "announceVisibleRange"]
        },
        {
          guard: "isMonthView",
          actions: ["focusPreviousYear", "announceVisibleRange"]
        },
        { actions: ["focusPreviousPage"] }
      ]
    },
    states: {
      idle: {
        tags: ["closed"],
        on: {
          "CONTROLLED.OPEN": {
            target: "open",
            actions: [
              "resetView",
              "focusFirstSelectedDate",
              "focusActiveCell"
            ]
          },
          "TRIGGER.CLICK": [{
            guard: "isOpenControlled",
            actions: ["invokeOnOpen"]
          }, {
            target: "open",
            actions: [
              "resetView",
              "focusFirstSelectedDate",
              "focusActiveCell",
              "invokeOnOpen"
            ]
          }],
          OPEN: [{
            guard: "isOpenControlled",
            actions: ["invokeOnOpen"]
          }, {
            target: "open",
            actions: [
              "resetView",
              "focusFirstSelectedDate",
              "focusActiveCell",
              "invokeOnOpen"
            ]
          }]
        }
      },
      focused: {
        tags: ["closed"],
        on: {
          "CONTROLLED.OPEN": {
            target: "open",
            actions: [
              "resetView",
              "focusFirstSelectedDate",
              "focusActiveCell"
            ]
          },
          "TRIGGER.CLICK": [{
            guard: "isOpenControlled",
            actions: ["invokeOnOpen"]
          }, {
            target: "open",
            actions: [
              "resetView",
              "focusFirstSelectedDate",
              "focusActiveCell",
              "invokeOnOpen"
            ]
          }],
          OPEN: [{
            guard: "isOpenControlled",
            actions: ["invokeOnOpen"]
          }, {
            target: "open",
            actions: [
              "resetView",
              "focusFirstSelectedDate",
              "focusActiveCell",
              "invokeOnOpen"
            ]
          }]
        }
      },
      open: {
        tags: ["open"],
        entry: ["resumeRangeSelection"],
        effects: ["trackDismissableElement", "trackPositioning"],
        exit: ["clearHoveredDate"],
        on: {
          "CONTROLLED.CLOSE": [
            {
              guard: and2("shouldRestoreFocus", "isInteractOutsideEvent"),
              target: "focused",
              actions: ["restoreFocusToTrigger"]
            },
            {
              guard: "shouldRestoreFocus",
              target: "focused",
              actions: ["restoreFocusToInput"]
            },
            { target: "idle" }
          ],
          "CELL.CLICK": [
            {
              guard: "isAboveMinView",
              actions: ["setFocusedValueForView", "setPreviousView"]
            },
            {
              guard: and2("isRangePicker", "hasSelectedRange"),
              actions: [
                "setActiveIndexToStart",
                "resetSelection",
                "setActiveIndexToEnd"
              ]
            },
            {
              guard: and2("isRangePicker", "isSelectingEndDate", "closeOnSelect", "isOpenControlled"),
              actions: [
                "setFocusedDate",
                "setSelectedDate",
                "setActiveIndexToStart",
                "clearHoveredDate",
                "invokeOnClose",
                "setRestoreFocus"
              ]
            },
            {
              guard: and2("isRangePicker", "isSelectingEndDate", "closeOnSelect"),
              target: "focused",
              actions: [
                "setFocusedDate",
                "setSelectedDate",
                "setActiveIndexToStart",
                "clearHoveredDate",
                "invokeOnClose",
                "restoreFocusToInput"
              ]
            },
            {
              guard: and2("isRangePicker", "isSelectingEndDate"),
              actions: [
                "setFocusedDate",
                "setSelectedDate",
                "setActiveIndexToStart",
                "clearHoveredDate"
              ]
            },
            {
              guard: "isRangePicker",
              actions: [
                "setFocusedDate",
                "setSelectedDate",
                "setActiveIndexToEnd"
              ]
            },
            {
              guard: and2("isMultiPicker", "canSelectDate"),
              actions: ["setFocusedDate", "toggleSelectedDate"]
            },
            {
              guard: "isMultiPicker",
              actions: ["setFocusedDate"]
            },
            {
              guard: and2("closeOnSelect", "isOpenControlled"),
              actions: [
                "setFocusedDate",
                "setSelectedDate",
                "invokeOnClose"
              ]
            },
            {
              guard: "closeOnSelect",
              target: "focused",
              actions: [
                "setFocusedDate",
                "setSelectedDate",
                "invokeOnClose",
                "restoreFocusToInput"
              ]
            },
            { actions: ["setFocusedDate", "setSelectedDate"] }
          ],
          "CELL.POINTER_MOVE": [{
            guard: and2("isRangePicker", "isSelectingEndDate", "isDayPointerMoveOutsideVisibleMonth"),
            actions: ["setHoveredDate"]
          }, {
            guard: and2("isRangePicker", "isSelectingEndDate"),
            actions: ["setHoveredDate", "setFocusedDate"]
          }],
          "TABLE.POINTER_LEAVE": {
            guard: "isRangePicker",
            actions: ["clearHoveredDate"]
          },
          "TABLE.POINTER_DOWN": { actions: ["disableTextSelection"] },
          "TABLE.POINTER_UP": { actions: ["enableTextSelection"] },
          "TABLE.ESCAPE": [{
            guard: "isOpenControlled",
            actions: ["focusFirstSelectedDate", "invokeOnClose"]
          }, {
            target: "focused",
            actions: [
              "focusFirstSelectedDate",
              "invokeOnClose",
              "restoreFocusToTrigger"
            ]
          }],
          "TABLE.ENTER": [
            {
              guard: "isAboveMinView",
              actions: ["setPreviousView"]
            },
            {
              guard: and2("isRangePicker", "hasSelectedRange"),
              actions: [
                "setActiveIndexToStart",
                "resetSelection",
                "setActiveIndexToEnd",
                "focusNextDay"
              ]
            },
            {
              guard: and2("isRangePicker", "isSelectingEndDate", "closeOnSelect", "isOpenControlled"),
              actions: [
                "setSelectedDate",
                "setActiveIndexToStart",
                "clearHoveredDate",
                "invokeOnClose"
              ]
            },
            {
              guard: and2("isRangePicker", "isSelectingEndDate", "closeOnSelect"),
              target: "focused",
              actions: [
                "setSelectedDate",
                "setActiveIndexToStart",
                "clearHoveredDate",
                "invokeOnClose",
                "restoreFocusToInput"
              ]
            },
            {
              guard: and2("isRangePicker", "isSelectingEndDate"),
              actions: [
                "setSelectedDate",
                "setActiveIndexToStart",
                "clearHoveredDate"
              ]
            },
            {
              guard: "isRangePicker",
              actions: [
                "setSelectedDate",
                "setActiveIndexToEnd",
                "focusNextDay"
              ]
            },
            {
              guard: and2("isMultiPicker", "canSelectDate"),
              actions: ["toggleSelectedDate"]
            },
            { guard: "isMultiPicker" },
            {
              guard: and2("closeOnSelect", "isOpenControlled"),
              actions: ["selectFocusedDate", "invokeOnClose"]
            },
            {
              guard: "closeOnSelect",
              target: "focused",
              actions: [
                "selectFocusedDate",
                "invokeOnClose",
                "restoreFocusToInput"
              ]
            },
            { actions: ["selectFocusedDate"] }
          ],
          "TABLE.ARROW_RIGHT": [
            {
              guard: "isMonthView",
              actions: ["focusNextMonth"]
            },
            {
              guard: "isYearView",
              actions: ["focusNextYear"]
            },
            { actions: ["focusNextDay", "setHoveredDate"] }
          ],
          "TABLE.ARROW_LEFT": [
            {
              guard: "isMonthView",
              actions: ["focusPreviousMonth"]
            },
            {
              guard: "isYearView",
              actions: ["focusPreviousYear"]
            },
            { actions: ["focusPreviousDay"] }
          ],
          "TABLE.ARROW_UP": [
            {
              guard: "isMonthView",
              actions: ["focusPreviousMonthColumn"]
            },
            {
              guard: "isYearView",
              actions: ["focusPreviousYearColumn"]
            },
            { actions: ["focusPreviousWeek"] }
          ],
          "TABLE.ARROW_DOWN": [
            {
              guard: "isMonthView",
              actions: ["focusNextMonthColumn"]
            },
            {
              guard: "isYearView",
              actions: ["focusNextYearColumn"]
            },
            { actions: ["focusNextWeek"] }
          ],
          "TABLE.PAGE_UP": { actions: ["focusPreviousSection"] },
          "TABLE.PAGE_DOWN": { actions: ["focusNextSection"] },
          "TABLE.HOME": [
            {
              guard: "isMonthView",
              actions: ["focusFirstMonth"]
            },
            {
              guard: "isYearView",
              actions: ["focusFirstYear"]
            },
            { actions: ["focusSectionStart"] }
          ],
          "TABLE.END": [
            {
              guard: "isMonthView",
              actions: ["focusLastMonth"]
            },
            {
              guard: "isYearView",
              actions: ["focusLastYear"]
            },
            { actions: ["focusSectionEnd"] }
          ],
          "TRIGGER.CLICK": [{
            guard: "isOpenControlled",
            actions: ["invokeOnClose"]
          }, {
            target: "focused",
            actions: ["invokeOnClose"]
          }],
          "VIEW.TOGGLE": { actions: ["setNextView"] },
          INTERACT_OUTSIDE: [
            {
              guard: "isOpenControlled",
              actions: ["setActiveIndexToStart", "invokeOnClose"]
            },
            {
              guard: "shouldRestoreFocus",
              target: "focused",
              actions: [
                "setActiveIndexToStart",
                "invokeOnClose",
                "restoreFocusToTrigger"
              ]
            },
            {
              target: "idle",
              actions: ["setActiveIndexToStart", "invokeOnClose"]
            }
          ],
          CLOSE: [{
            guard: "isOpenControlled",
            actions: ["setActiveIndexToStart", "invokeOnClose"]
          }, {
            target: "idle",
            actions: ["setActiveIndexToStart", "invokeOnClose"]
          }]
        }
      }
    },
    implementations: {
      guards: {
        isAboveMinView: ({ context, prop }) => isAboveMinView(context.get("view"), prop("minView")),
        isDayView: ({ context, event }) => (event.view || context.get("view")) === "day",
        isMonthView: ({ context, event }) => (event.view || context.get("view")) === "month",
        isYearView: ({ context, event }) => (event.view || context.get("view")) === "year",
        isRangePicker: ({ prop }) => prop("selectionMode") === "range",
        hasSelectedRange: ({ context }) => context.get("value").length === 2,
        isMultiPicker: ({ prop }) => prop("selectionMode") === "multiple",
        canSelectDate: (params) => {
          const { context, prop, event } = params;
          const maxSelectedDates = prop("maxSelectedDates");
          if (maxSelectedDates == null) return true;
          const existingValues = context.get("value");
          const currentValue = normalizeValue(params, event.value ?? context.get("focusedValue"));
          if (existingValues.some((date) => isDateEqual(date, currentValue))) return true;
          return existingValues.length < maxSelectedDates;
        },
        shouldRestoreFocus: ({ context }) => !!context.get("restoreFocus"),
        isSelectingEndDate: ({ context }) => context.get("activeIndex") === 1,
        closeOnSelect: ({ prop }) => !!prop("closeOnSelect"),
        isOpenControlled: ({ prop }) => prop("open") != void 0 || !!prop("inline"),
        isInteractOutsideEvent: ({ event }) => event.previousEvent?.type === "INTERACT_OUTSIDE",
        isInputValueEmpty: ({ event }) => event.value.trim() === "",
        shouldFixOnBlur: ({ event }) => !!event.fixOnBlur,
        isDayPointerMoveOutsideVisibleMonth: ({ event }) => event.cell === "day" && event.outsideRange === true
      },
      effects: {
        trackPositioning({ context, prop, scope }) {
          if (prop("inline")) return;
          if (!context.get("currentPlacement")) context.set("currentPlacement", prop("positioning").placement);
          const anchorEl = getControlEl2(scope);
          const getPositionerEl$1 = () => getPositionerEl3(scope);
          return getPlacement(anchorEl, getPositionerEl$1, {
            ...prop("positioning"),
            defer: true,
            onComplete(data) {
              context.set("currentPlacement", data.placement);
            }
          });
        },
        setupLiveRegion({ scope, refs }) {
          const doc = scope.getDoc();
          refs.set("announcer", createLiveRegion({
            level: "assertive",
            document: doc
          }));
          return () => refs.get("announcer")?.destroy?.();
        },
        trackDismissableElement({ scope, send, context, prop }) {
          if (prop("inline")) return;
          const getContentEl$1 = () => getContentEl3(scope);
          return trackDismissableElement(getContentEl$1, {
            type: "popover",
            defer: true,
            getRootNode: scope.getRootNode,
            layerStyleTargets: [() => getPositionerEl3(scope)],
            exclude: [
              ...getInputEls(scope),
              getTriggerEl3(scope),
              getClearTriggerEl2(scope)
            ],
            onInteractOutside(event) {
              context.set("restoreFocus", !event.detail.focusable);
            },
            onDismiss() {
              send({ type: "INTERACT_OUTSIDE" });
            },
            onEscapeKeyDown(event) {
              event.preventDefault();
              send({
                type: "TABLE.ESCAPE",
                src: "dismissable",
                focusVisible: true
              });
            }
          });
        }
      },
      actions: {
        setNextView({ context, prop }) {
          const nextView = getNextView(context.get("view"), prop("minView"), prop("maxView"));
          context.set("view", nextView);
        },
        setPreviousView({ context, prop }) {
          const prevView = getPreviousView(context.get("view"), prop("minView"), prop("maxView"));
          context.set("view", prevView);
        },
        setView({ context, event }) {
          context.set("view", event.view);
        },
        setRestoreFocus({ context }) {
          context.set("restoreFocus", true);
        },
        announceValueText({ context, prop, refs }) {
          const value = context.get("value");
          const locale = prop("locale");
          const timeZone = prop("timeZone");
          let announceText;
          if (prop("selectionMode") === "range") {
            const [startDate, endDate] = value;
            if (startDate && endDate) announceText = formatSelectedDate(startDate, endDate, locale, timeZone);
            else if (startDate) announceText = formatSelectedDate(startDate, null, locale, timeZone);
            else if (endDate) announceText = formatSelectedDate(endDate, null, locale, timeZone);
            else announceText = "";
          } else announceText = value.map((date) => formatSelectedDate(date, null, locale, timeZone)).filter(Boolean).join(",");
          refs.get("announcer")?.announce(announceText, 3e3);
        },
        announceVisibleRange({ computed, refs }) {
          const { formatted } = computed("visibleRangeText");
          refs.get("announcer")?.announce(formatted);
        },
        disableTextSelection({ scope }) {
          disableTextSelection({
            target: getContentEl3(scope),
            doc: scope.getDoc()
          });
        },
        enableTextSelection({ scope }) {
          restoreTextSelection({
            doc: scope.getDoc(),
            target: getContentEl3(scope)
          });
        },
        focusFirstSelectedDate(params) {
          const { context } = params;
          if (!context.get("value").length) return;
          setFocusedValue(params, context.get("value")[0]);
        },
        syncInputElement({ scope, computed }) {
          raf(() => {
            getInputEls(scope).forEach((inputEl, index) => {
              setElementValue(inputEl, computed("valueAsString")[index] || "");
            });
          });
        },
        setFocusedDate(params) {
          const { event } = params;
          setFocusedValue(params, Array.isArray(event.value) ? event.value[0] : event.value);
        },
        setFocusedValueForView(params) {
          const { context, event } = params;
          setFocusedValue(params, context.get("focusedValue").set({ [context.get("view")]: event.value }));
        },
        focusNextMonth(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").add({ months: 1 }));
        },
        focusPreviousMonth(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ months: 1 }));
        },
        setDateValue({ context, event, prop }) {
          if (!Array.isArray(event.value)) return;
          const value = event.value.map((date) => constrainValue(date, prop("min"), prop("max")));
          context.set("value", value);
        },
        clearDateValue({ context }) {
          context.set("value", []);
        },
        setSelectedDate(params) {
          const { context, event } = params;
          const values = Array.from(context.get("value"));
          const activeIndex = context.get("activeIndex");
          const existingValue = values[activeIndex];
          const newValue = normalizeValue(params, event.value ?? context.get("focusedValue"));
          values[activeIndex] = preserveTime(existingValue, newValue);
          context.set("value", adjustStartAndEndDate(values));
        },
        resetSelection(params) {
          const { context, event } = params;
          const existingValue = context.get("value")[0];
          const newValue = normalizeValue(params, event.value ?? context.get("focusedValue"));
          context.set("value", [preserveTime(existingValue, newValue)]);
        },
        toggleSelectedDate(params) {
          const { context, event } = params;
          const currentValue = normalizeValue(params, event.value ?? context.get("focusedValue"));
          const existingValues = context.get("value");
          const index = existingValues.findIndex((date) => isDateEqual(date, currentValue));
          if (index === -1) {
            const values = [...existingValues, currentValue];
            context.set("value", sortDates(values));
          } else {
            const values = Array.from(existingValues);
            values.splice(index, 1);
            context.set("value", sortDates(values));
          }
        },
        setHoveredDate({ context, event }) {
          context.set("hoveredValue", event.value);
        },
        clearHoveredDate({ context }) {
          context.set("hoveredValue", null);
        },
        selectFocusedDate({ context, computed }) {
          const values = Array.from(context.get("value"));
          const activeIndex = context.get("activeIndex");
          const existingValue = values[activeIndex];
          const newValue = context.get("focusedValue").copy();
          values[activeIndex] = preserveTime(existingValue, newValue);
          context.set("value", adjustStartAndEndDate(values));
          const valueAsString = computed("valueAsString");
          context.set("inputValue", {
            index: activeIndex,
            value: valueAsString[activeIndex]
          });
        },
        focusPreviousDay(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ days: 1 }));
        },
        focusNextDay(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").add({ days: 1 }));
        },
        focusPreviousWeek(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ weeks: 1 }));
        },
        focusNextWeek(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").add({ weeks: 1 }));
        },
        focusNextPage(params) {
          const { context, computed, prop } = params;
          setAdjustedValue(params, getNextPage(context.get("focusedValue"), context.get("startValue"), computed("visibleDuration"), prop("locale"), prop("min"), prop("max")));
        },
        focusPreviousPage(params) {
          const { context, computed, prop } = params;
          setAdjustedValue(params, getPreviousPage(context.get("focusedValue"), context.get("startValue"), computed("visibleDuration"), prop("locale"), prop("min"), prop("max")));
        },
        focusSectionStart(params) {
          const { context } = params;
          setFocusedValue(params, context.get("startValue").copy());
        },
        focusSectionEnd(params) {
          const { computed } = params;
          setFocusedValue(params, computed("endValue").copy());
        },
        focusNextSection(params) {
          const { context, event, computed, prop } = params;
          const nextSection = getNextSection(context.get("focusedValue"), context.get("startValue"), event.larger, computed("visibleDuration"), prop("locale"), prop("min"), prop("max"));
          if (!nextSection) return;
          setAdjustedValue(params, nextSection);
        },
        focusPreviousSection(params) {
          const { context, event, computed, prop } = params;
          const previousSection = getPreviousSection(context.get("focusedValue"), context.get("startValue"), event.larger, computed("visibleDuration"), prop("locale"), prop("min"), prop("max"));
          if (!previousSection) return;
          setAdjustedValue(params, previousSection);
        },
        focusNextYear(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").add({ years: 1 }));
        },
        focusPreviousYear(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ years: 1 }));
        },
        focusNextDecade(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").add({ years: 10 }));
        },
        focusPreviousDecade(params) {
          const { context } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ years: 10 }));
        },
        clearFocusedDate(params) {
          const { context, prop } = params;
          const calendar = context.get("focusedValue").calendar;
          setFocusedValue(params, getTodayDate(prop("timeZone"), calendar));
        },
        focusPreviousMonthColumn(params) {
          const { context, event } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ months: event.columns }));
        },
        focusNextMonthColumn(params) {
          const { context, event } = params;
          setFocusedValue(params, context.get("focusedValue").add({ months: event.columns }));
        },
        focusPreviousYearColumn(params) {
          const { context, event } = params;
          setFocusedValue(params, context.get("focusedValue").subtract({ years: event.columns }));
        },
        focusNextYearColumn(params) {
          const { context, event } = params;
          setFocusedValue(params, context.get("focusedValue").add({ years: event.columns }));
        },
        focusFirstMonth(params) {
          const { context } = params;
          const focused = context.get("focusedValue");
          const minMonth = focused.calendar.getMinimumMonthInYear?.(focused) ?? 1;
          setFocusedValue(params, focused.set({ month: minMonth }));
        },
        focusLastMonth(params) {
          const { context } = params;
          const focused = context.get("focusedValue");
          const maxMonth = focused.calendar.getMonthsInYear(focused);
          setFocusedValue(params, focused.set({ month: maxMonth }));
        },
        focusFirstYear(params) {
          const { context } = params;
          const range = getDecadeRange(context.get("focusedValue").year);
          setFocusedValue(params, context.get("focusedValue").set({ year: range[0] }));
        },
        focusLastYear(params) {
          const { context } = params;
          const range = getDecadeRange(context.get("focusedValue").year);
          setFocusedValue(params, context.get("focusedValue").set({ year: range[range.length - 1] }));
        },
        setActiveIndex({ context, event }) {
          context.set("activeIndex", event.index);
        },
        setActiveIndexToEnd({ context }) {
          context.set("activeIndex", 1);
        },
        setActiveIndexToStart({ context }) {
          context.set("activeIndex", 0);
        },
        resumeRangeSelection({ context, prop }) {
          if (prop("selectionMode") === "range" && context.get("value").length === 1) context.set("activeIndex", 1);
        },
        focusActiveCell({ scope, context, event }) {
          if (event.src === "input.click") return;
          raf(() => {
            const view = context.get("view");
            getFocusedCell(scope, view)?.focus({ preventScroll: true });
          });
        },
        focusActiveCellIfNeeded({ scope, context, event }) {
          if (!event.focus) return;
          raf(() => {
            const view = context.get("view");
            getFocusedCell(scope, view)?.focus({ preventScroll: true });
          });
        },
        setHoveredValueIfKeyboard({ context, event, prop }) {
          if (!(event.type.startsWith("TABLE.ARROW") || [
            "TABLE.ENTER",
            "TABLE.HOME",
            "TABLE.END",
            "TABLE.PAGE_UP",
            "TABLE.PAGE_DOWN"
          ].includes(event.type)) || prop("selectionMode") !== "range" || context.get("activeIndex") === 0) return;
          context.set("hoveredValue", context.get("focusedValue").copy());
        },
        restoreFocusToTrigger({ scope, event }) {
          const contentEl = getContentEl3(scope);
          const focusOptions = getReturnFocusOptions(event);
          raf(() => {
            if (isFocusOutside(scope.getActiveElement(), [contentEl])) return;
            getTriggerEl3(scope)?.focus(focusOptions);
          });
        },
        focusFirstInputElement({ scope, event }) {
          if (event.focus === false) return;
          raf(() => {
            const [inputEl] = getInputEls(scope);
            (inputEl ?? getTriggerEl3(scope))?.focus({ preventScroll: true });
          });
        },
        focusInputElement({ scope }) {
          raf(() => focusInputEl2(scope));
        },
        restoreFocusToInput({ scope }) {
          const contentEl = getContentEl3(scope);
          raf(() => {
            if (isFocusOutside(scope.getActiveElement(), [contentEl])) return;
            focusInputEl2(scope);
          });
        },
        syncMonthSelectElement({ scope, context }) {
          const monthSelectEl = getMonthSelectEl(scope);
          setElementValue(monthSelectEl, context.get("startValue").month.toString());
        },
        syncYearSelectElement({ scope, context }) {
          const yearSelectEl = getYearSelectEl(scope);
          setElementValue(yearSelectEl, context.get("startValue").year.toString());
        },
        setInputValue({ context, event }) {
          if (context.get("activeIndex") !== event.index) return;
          context.set("inputValue", {
            index: event.index,
            value: event.value
          });
        },
        syncInputValue({ scope, context }) {
          const { index, value } = context.get("inputValue");
          queueMicrotask(() => {
            setElementValue(getInputEls(scope)[index], value);
          });
        },
        focusParsedDate(params) {
          const { event, prop } = params;
          if (event.index == null) return;
          const date = prop("parse")(event.value, {
            locale: prop("locale"),
            timeZone: prop("timeZone")
          });
          if (!date || !isValidDate(date)) return;
          setFocusedValue(params, date);
        },
        selectParsedDate({ context, event, prop }) {
          if (event.index == null) return;
          let date = prop("parse")(event.value, {
            locale: prop("locale"),
            timeZone: prop("timeZone")
          });
          if (!date || !isValidDate(date)) {
            if (event.value) date = context.get("focusedValue").copy();
          }
          if (!date) return;
          date = constrainValue(date, prop("min"), prop("max"));
          const values = Array.from(context.get("value"));
          values[event.index] = preserveTime(values[event.index], date);
          const adjustedValues = adjustStartAndEndDate(values);
          context.set("value", adjustedValues);
          const valueAsString = getValueAsString(adjustedValues, prop);
          context.set("inputValue", {
            index: event.index,
            value: valueAsString[event.index]
          });
        },
        resetView({ context }) {
          context.set("view", context.initial("view"));
        },
        setStartValue({ context, computed, prop }) {
          const focusedValue = context.get("focusedValue");
          if (!isDateOutsideRange(focusedValue, context.get("startValue"), computed("endValue"))) return;
          const startValue = alignDate(focusedValue, "start", { months: prop("numOfMonths") }, prop("locale"));
          context.set("startValue", startValue);
        },
        invokeOnOpen({ prop, context }) {
          if (prop("inline")) return;
          prop("onOpenChange")?.({
            open: true,
            value: context.get("value")
          });
        },
        invokeOnClose({ prop, context }) {
          if (prop("inline")) return;
          prop("onOpenChange")?.({
            open: false,
            value: context.get("value")
          });
        },
        invokeOnVisibleRangeChange({ prop, context, computed }) {
          prop("onVisibleRangeChange")?.({
            view: context.get("view"),
            visibleRange: computed("visibleRange")
          });
        },
        toggleVisibility({ event, send, prop }) {
          send({
            type: prop("open") ? "CONTROLLED.OPEN" : "CONTROLLED.CLOSE",
            previousEvent: event
          });
        }
      }
    }
  });
  var normalizeValue = (ctx, value) => {
    const { context, prop } = ctx;
    const view = context.get("view");
    let dateValue = typeof value === "number" ? context.get("focusedValue").set({ [view]: value }) : value;
    eachView((view2) => {
      if (isBelowMinView(view2, prop("minView"))) dateValue = dateValue.set({ [view2]: view2 === "day" ? 1 : 0 });
    });
    return dateValue;
  };
  var preserveTime = (existingDate, newDate) => {
    if (!existingDate || !("hour" in existingDate)) return newDate;
    const isZoned = "timeZone" in existingDate;
    let dateWithTime = newDate;
    if (!("hour" in newDate)) {
      if (isZoned) dateWithTime = $d07e34cce18680fd$export$84c95a83c799e074($d07e34cce18680fd$export$b21e0b124e224484(newDate), existingDate.timeZone);
      else dateWithTime = $d07e34cce18680fd$export$b21e0b124e224484(newDate);
    }
    return dateWithTime.set({
      hour: existingDate.hour,
      minute: existingDate.minute,
      second: existingDate.second,
      millisecond: existingDate.millisecond
    });
  };
  function setFocusedValue(ctx, mixedValue) {
    const { context, prop, computed } = ctx;
    if (!mixedValue) return;
    const value = normalizeValue(ctx, mixedValue);
    if (isDateEqual(context.get("focusedValue"), value)) return;
    const adjustedValue = getAdjustedDateFn(computed("visibleDuration"), prop("locale"), prop("min"), prop("max"))({
      focusedDate: value,
      startDate: context.get("startValue")
    });
    context.set("startValue", adjustedValue.startDate);
    context.set("focusedValue", adjustedValue.focusedDate);
  }
  function setAdjustedValue(ctx, value) {
    const { context } = ctx;
    context.set("startValue", value.startDate);
    const focusedValue = context.get("focusedValue");
    if (isDateEqual(focusedValue, value.focusedDate)) return;
    context.set("focusedValue", value.focusedDate);
  }
  function getReturnFocusOptions(event) {
    return event.focusVisible ?? event.previousEvent?.focusVisible ? {
      preventScroll: true,
      focusVisible: true
    } : { preventScroll: true };
  }

  // node_modules/@zag-js/vanilla/dist/normalize-props.mjs
  var propMap = {
    onFocus: "onFocusin",
    onBlur: "onFocusout",
    onChange: "onInput",
    onDoubleClick: "onDblclick",
    htmlFor: "for",
    className: "class",
    defaultValue: "value",
    defaultChecked: "checked"
  };
  var caseSensitiveSvgAttrs = /* @__PURE__ */ new Set(["viewBox", "preserveAspectRatio"]);
  var normalizeProps = createNormalizer((props) => {
    return Object.entries(props).reduce((acc, [key, value]) => {
      if (value === void 0) return acc;
      if (key in propMap) key = propMap[key];
      const normalizedKey = caseSensitiveSvgAttrs.has(key) ? key : key.toLowerCase();
      acc[normalizedKey] = value;
      return acc;
    }, {});
  });

  // node_modules/@zag-js/vanilla/dist/spread-props.mjs
  var prevAttrsMap = /* @__PURE__ */ new WeakMap();
  var assignableProps = /* @__PURE__ */ new Set([
    "value",
    "checked",
    "selected"
  ]);
  var caseSensitiveSvgAttrs2 = /* @__PURE__ */ new Set([
    "viewBox",
    "preserveAspectRatio",
    "clipPath",
    "clipRule",
    "fillRule",
    "strokeWidth",
    "strokeLinecap",
    "strokeLinejoin",
    "strokeDasharray",
    "strokeDashoffset",
    "strokeMiterlimit"
  ]);
  var isSvgElement = (node) => {
    return node.tagName === "svg" || node.namespaceURI === "http://www.w3.org/2000/svg";
  };
  var getAttributeName = (node, attrName) => {
    return isSvgElement(node) && caseSensitiveSvgAttrs2.has(attrName) ? attrName : attrName.toLowerCase();
  };
  var toCssProperty = (key) => key.startsWith("--") ? key : key.replace(/[A-Z]/g, (match3) => `-${match3.toLowerCase()}`);
  var applyStyle = (node, prevStyle, nextStyle) => {
    if (typeof nextStyle === "string") {
      node.setAttribute("style", nextStyle);
      return;
    }
    if (nextStyle == null && typeof prevStyle === "string") {
      node.removeAttribute("style");
      return;
    }
    const style = node.style;
    if (style == null) return;
    for (const key in prevStyle) if (nextStyle?.[key] == null) style.removeProperty(toCssProperty(key));
    for (const key in nextStyle) {
      const value = nextStyle[key];
      if (value == null) style.removeProperty(toCssProperty(key));
      else style.setProperty(toCssProperty(key), String(value));
    }
  };
  function spreadProps(node, attrs, machineId) {
    const scopeKey = machineId || "default";
    let machineMap = prevAttrsMap.get(node);
    if (!machineMap) {
      machineMap = /* @__PURE__ */ new Map();
      prevAttrsMap.set(node, machineMap);
    }
    const oldAttrs = machineMap.get(scopeKey) || {};
    const attrKeys = Object.keys(attrs);
    const addEvt = (e, f) => {
      node.addEventListener(e.toLowerCase(), f);
    };
    const remEvt = (e, f) => {
      node.removeEventListener(e.toLowerCase(), f);
    };
    const onEvents = (attr) => attr.startsWith("on");
    const others = (attr) => !attr.startsWith("on");
    const setup2 = (attr) => addEvt(attr.substring(2), attrs[attr]);
    const teardown = (attr) => remEvt(attr.substring(2), attrs[attr]);
    const apply = (attrName) => {
      const value = attrs[attrName];
      const oldValue = oldAttrs[attrName];
      if (value === oldValue) return;
      if (attrName === "class") {
        node.className = value ?? "";
        return;
      }
      if (attrName === "style") {
        applyStyle(node, oldValue, value);
        return;
      }
      if (assignableProps.has(attrName)) {
        node[attrName] = value ?? "";
        return;
      }
      if (typeof value === "boolean" && !attrName.includes("aria-")) {
        node.toggleAttribute(getAttributeName(node, attrName), value);
        return;
      }
      if (attrName === "children") {
        node.innerHTML = value;
        return;
      }
      if (value != null) {
        node.setAttribute(getAttributeName(node, attrName), value);
        return;
      }
      node.removeAttribute(getAttributeName(node, attrName));
    };
    for (const key in oldAttrs) if (attrs[key] == null) {
      if (key === "class") node.className = "";
      else if (key === "style") applyStyle(node, oldAttrs[key], void 0);
      else if (assignableProps.has(key)) node[key] = "";
      else node.removeAttribute(getAttributeName(node, key));
    }
    Object.keys(oldAttrs).filter(onEvents).forEach((evt) => {
      remEvt(evt.substring(2), oldAttrs[evt]);
    });
    attrKeys.filter(onEvents).forEach(setup2);
    attrKeys.filter(others).forEach(apply);
    machineMap.set(scopeKey, attrs);
    return function cleanup() {
      attrKeys.filter(onEvents).forEach(teardown);
      const currentMachineMap = prevAttrsMap.get(node);
      if (currentMachineMap) {
        currentMachineMap.delete(scopeKey);
        if (currentMachineMap.size === 0) prevAttrsMap.delete(node);
      }
    };
  }

  // node_modules/@zag-js/store/dist/global.mjs
  function glob() {
    if (typeof globalThis !== "undefined") return globalThis;
    if (typeof self !== "undefined") return self;
    if (typeof window !== "undefined") return window;
    if (typeof global !== "undefined") return global;
  }
  function globalRef(key, value) {
    const g = glob();
    if (!g) return value();
    g[key] || (g[key] = value());
    return g[key];
  }
  var refSet = globalRef("__zag__refSet", () => /* @__PURE__ */ new WeakSet());

  // node_modules/@zag-js/store/dist/utils.mjs
  var isReactElement2 = (x) => typeof x === "object" && x !== null && "$$typeof" in x && "props" in x;
  var isVueElement2 = (x) => typeof x === "object" && x !== null && "__v_isVNode" in x;
  var isDOMElement = (x) => typeof x === "object" && x !== null && "nodeType" in x && typeof x.nodeName === "string";
  var isElement3 = (x) => isReactElement2(x) || isVueElement2(x) || isDOMElement(x);
  var isObject3 = (x) => x !== null && typeof x === "object";
  var canProxy = (x) => isObject3(x) && !refSet.has(x) && (Array.isArray(x) || !(Symbol.iterator in x)) && !isElement3(x) && !(x instanceof WeakMap) && !(x instanceof WeakSet) && !(x instanceof Error) && !(x instanceof Number) && !(x instanceof Date) && !(x instanceof String) && !(x instanceof RegExp) && !(x instanceof ArrayBuffer) && !(x instanceof Promise) && !(x instanceof File) && !(x instanceof Blob) && !(x instanceof AbortController);
  var isDev2 = () => true;

  // node_modules/proxy-compare/dist/index.js
  var GET_ORIGINAL_SYMBOL = /* @__PURE__ */ Symbol();
  var getProto = Object.getPrototypeOf;
  var objectsToTrack = /* @__PURE__ */ new WeakMap();
  var isObjectToTrack = (obj) => obj && (objectsToTrack.has(obj) ? objectsToTrack.get(obj) : getProto(obj) === Object.prototype || getProto(obj) === Array.prototype);
  var getUntracked = (obj) => {
    if (isObjectToTrack(obj)) {
      return obj[GET_ORIGINAL_SYMBOL] || null;
    }
    return null;
  };
  var markToTrack = (obj, mark = true) => {
    objectsToTrack.set(obj, mark);
  };

  // node_modules/@zag-js/store/dist/proxy.mjs
  var proxyStateMap = globalRef("__zag__proxyStateMap", () => /* @__PURE__ */ new WeakMap());
  var buildProxyFunction = (objectIs = Object.is, newProxy = (target, handler) => new Proxy(target, handler), snapCache = /* @__PURE__ */ new WeakMap(), createSnapshot = (target, version) => {
    const cache = snapCache.get(target);
    if (cache?.[0] === version) return cache[1];
    const snap = Array.isArray(target) ? [] : Object.create(Object.getPrototypeOf(target));
    markToTrack(snap, true);
    snapCache.set(target, [version, snap]);
    Reflect.ownKeys(target).forEach((key) => {
      const value = Reflect.get(target, key);
      if (refSet.has(value)) {
        markToTrack(value, false);
        snap[key] = value;
      } else if (proxyStateMap.has(value)) snap[key] = snapshot(value);
      else snap[key] = value;
    });
    return Object.freeze(snap);
  }, proxyCache = /* @__PURE__ */ new WeakMap(), versionHolder = [1, 1], proxyFunction2 = (initialObject) => {
    if (!isObject3(initialObject)) throw new Error("object required");
    const found = proxyCache.get(initialObject);
    if (found) return found;
    let version = versionHolder[0];
    const listeners = /* @__PURE__ */ new Set();
    const notifyUpdate = (op, nextVersion = ++versionHolder[0]) => {
      if (version !== nextVersion) {
        version = nextVersion;
        listeners.forEach((listener) => listener(op, nextVersion));
      }
    };
    let checkVersion = versionHolder[1];
    const ensureVersion = (nextCheckVersion = ++versionHolder[1]) => {
      if (checkVersion !== nextCheckVersion && !listeners.size) {
        checkVersion = nextCheckVersion;
        propProxyStates.forEach(([propProxyState]) => {
          const propVersion = propProxyState[1](nextCheckVersion);
          if (propVersion > version) version = propVersion;
        });
      }
      return version;
    };
    const createPropListener = (prop) => (op, nextVersion) => {
      const newOp = [...op];
      newOp[1] = [prop, ...newOp[1]];
      notifyUpdate(newOp, nextVersion);
    };
    const propProxyStates = /* @__PURE__ */ new Map();
    const addPropListener = (prop, propProxyState) => {
      if (isDev2() && propProxyStates.has(prop)) throw new Error("prop listener already exists");
      if (listeners.size) {
        const remove2 = propProxyState[3](createPropListener(prop));
        propProxyStates.set(prop, [propProxyState, remove2]);
      } else propProxyStates.set(prop, [propProxyState]);
    };
    const removePropListener = (prop) => {
      const entry = propProxyStates.get(prop);
      if (entry) {
        propProxyStates.delete(prop);
        entry[1]?.();
      }
    };
    const addListener = (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) propProxyStates.forEach(([propProxyState, prevRemove], prop) => {
        if (isDev2() && prevRemove) throw new Error("remove already exists");
        const remove2 = propProxyState[3](createPropListener(prop));
        propProxyStates.set(prop, [propProxyState, remove2]);
      });
      const removeListener = () => {
        listeners.delete(listener);
        if (listeners.size === 0) propProxyStates.forEach(([propProxyState, remove2], prop) => {
          if (remove2) {
            remove2();
            propProxyStates.set(prop, [propProxyState]);
          }
        });
      };
      return removeListener;
    };
    const baseObject = Array.isArray(initialObject) ? [] : Object.create(Object.getPrototypeOf(initialObject));
    const proxyObject = newProxy(baseObject, {
      deleteProperty(target, prop) {
        const prevValue = Reflect.get(target, prop);
        removePropListener(prop);
        const deleted = Reflect.deleteProperty(target, prop);
        if (deleted) notifyUpdate([
          "delete",
          [prop],
          prevValue
        ]);
        return deleted;
      },
      set(target, prop, value, receiver) {
        const hasPrevValue = Reflect.has(target, prop);
        const prevValue = Reflect.get(target, prop, receiver);
        if (hasPrevValue && (objectIs(prevValue, value) || proxyCache.has(value) && objectIs(prevValue, proxyCache.get(value)))) return true;
        removePropListener(prop);
        if (isObject3(value)) value = getUntracked(value) || value;
        let nextValue = value;
        if (Object.getOwnPropertyDescriptor(target, prop)?.set) {
        } else {
          if (!proxyStateMap.has(value) && canProxy(value)) nextValue = proxy(value);
          const childProxyState = !refSet.has(nextValue) && proxyStateMap.get(nextValue);
          if (childProxyState) addPropListener(prop, childProxyState);
        }
        Reflect.set(target, prop, nextValue, receiver);
        notifyUpdate([
          "set",
          [prop],
          value,
          prevValue
        ]);
        return true;
      }
    });
    proxyCache.set(initialObject, proxyObject);
    const proxyState = [
      baseObject,
      ensureVersion,
      createSnapshot,
      addListener
    ];
    proxyStateMap.set(proxyObject, proxyState);
    Reflect.ownKeys(initialObject).forEach((key) => {
      const desc = Object.getOwnPropertyDescriptor(initialObject, key);
      if (desc.get || desc.set) Object.defineProperty(baseObject, key, desc);
      else proxyObject[key] = initialObject[key];
    });
    return proxyObject;
  }) => [
    proxyFunction2,
    proxyStateMap,
    refSet,
    objectIs,
    newProxy,
    canProxy,
    snapCache,
    createSnapshot,
    proxyCache,
    versionHolder
  ];
  var [proxyFunction] = buildProxyFunction();
  function proxy(initialObject = {}) {
    return proxyFunction(initialObject);
  }
  function subscribe(proxyObject, callback, notifyInSync) {
    const proxyState = proxyStateMap.get(proxyObject);
    if (isDev2() && !proxyState) console.warn("Please use proxy object");
    let promise;
    const ops = [];
    const addListener = proxyState[3];
    let isListenerActive = false;
    const listener = (op) => {
      ops.push(op);
      if (notifyInSync) {
        callback(ops.splice(0));
        return;
      }
      if (!promise) promise = Promise.resolve().then(() => {
        promise = void 0;
        if (isListenerActive) callback(ops.splice(0));
      });
    };
    const removeListener = addListener(listener);
    isListenerActive = true;
    return () => {
      isListenerActive = false;
      removeListener();
    };
  }
  function snapshot(proxyObject) {
    const proxyState = proxyStateMap.get(proxyObject);
    if (isDev2() && !proxyState) console.warn("Please use proxy object");
    const [target, ensureVersion, createSnapshot] = proxyState;
    return createSnapshot(target, ensureVersion());
  }

  // node_modules/@zag-js/vanilla/dist/bindable.mjs
  function bindable(props) {
    const initial = props().value ?? props().defaultValue;
    if (props().debug) console.log(`[bindable > ${props().debug}] initial`, initial);
    const eq = props().isEqual ?? Object.is;
    const store = proxy({ value: initial });
    const controlled = () => props().value !== void 0;
    return {
      initial,
      ref: store,
      get() {
        return controlled() ? props().value : store.value;
      },
      set(nextValue) {
        const prev2 = controlled() ? props().value : store.value;
        const next2 = isFunction(nextValue) ? nextValue(prev2) : nextValue;
        if (props().debug) console.log(`[bindable > ${props().debug}] setValue`, {
          next: next2,
          prev: prev2
        });
        if (!controlled()) store.value = next2;
        if (!eq(next2, prev2)) props().onChange?.(next2, prev2);
      },
      invoke(nextValue, prevValue) {
        props().onChange?.(nextValue, prevValue);
      },
      hash(value) {
        return props().hash?.(value) ?? String(value);
      }
    };
  }
  bindable.cleanup = (_fn) => {
  };
  bindable.ref = (defaultValue) => {
    let value = defaultValue;
    return {
      get: () => value,
      set: (next2) => {
        value = next2;
      }
    };
  };

  // node_modules/@zag-js/vanilla/dist/refs.mjs
  function createRefs(refs) {
    const ref2 = { current: refs };
    return {
      get(key) {
        return ref2.current[key];
      },
      set(key, value) {
        ref2.current[key] = value;
      }
    };
  }

  // node_modules/@zag-js/vanilla/dist/merge-machine-props.mjs
  var { defineProperty, getOwnPropertyDescriptor, getOwnPropertyDescriptors } = Object;
  function mergeMachineProps(prev2, next2) {
    if (Object.is(prev2, next2)) return prev2;
    if (!isPlainObject(prev2) || !isPlainObject(next2)) return next2 === void 0 ? prev2 : next2;
    let result = prev2;
    const set = (key, descriptor) => {
      if (result === prev2) result = Object.defineProperties({}, getOwnPropertyDescriptors(prev2));
      defineProperty(result, key, descriptor);
    };
    for (const [key, descriptor] of Object.entries(getOwnPropertyDescriptors(next2))) {
      if (!descriptor.enumerable) continue;
      if (descriptor.get) {
        set(key, descriptor);
        continue;
      }
      const nextValue = descriptor.value;
      if (nextValue === void 0) continue;
      const prevIsGetter = !!getOwnPropertyDescriptor(prev2, key)?.get;
      const prevValue = prev2[key];
      const value = isPlainObject(prevValue) && isPlainObject(nextValue) ? mergeMachineProps(prevValue, nextValue) : nextValue;
      if (!prevIsGetter && Object.is(prevValue, value)) continue;
      set(key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true
      });
    }
    return result;
  }

  // node_modules/@zag-js/vanilla/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/typeof.mjs
  function _typeof4(o) {
    "@babel/helpers - typeof";
    return _typeof4 = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o2) {
      return typeof o2;
    } : function(o2) {
      return o2 && "function" == typeof Symbol && o2.constructor === Symbol && o2 !== Symbol.prototype ? "symbol" : typeof o2;
    }, _typeof4(o);
  }

  // node_modules/@zag-js/vanilla/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPrimitive.mjs
  function toPrimitive4(t, e) {
    if ("object" != _typeof4(t) || !t) return t;
    var r;
    if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
      var i = r.call(t, e || "default");
      if ("object" != _typeof4(i)) return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return ("string" === e ? String : Number)(t);
  }

  // node_modules/@zag-js/vanilla/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/toPropertyKey.mjs
  function toPropertyKey4(t) {
    var i = toPrimitive4(t, "string");
    return "symbol" == _typeof4(i) ? i : i + "";
  }

  // node_modules/@zag-js/vanilla/dist/_virtual/_@oxc-project_runtime@0.162.0/helpers/esm/defineProperty.mjs
  function _defineProperty4(e, r, t) {
    return (r = toPropertyKey4(r)) in e ? Object.defineProperty(e, r, {
      value: t,
      enumerable: true,
      configurable: true,
      writable: true
    }) : e[r] = t, e;
  }

  // node_modules/@zag-js/vanilla/dist/machine.mjs
  var VanillaMachine = class {
    constructor(machine4, userProps = {}) {
      this.machine = machine4;
      _defineProperty4(this, "scope", void 0);
      _defineProperty4(this, "context", void 0);
      _defineProperty4(this, "prop", void 0);
      _defineProperty4(this, "state", void 0);
      _defineProperty4(this, "refs", void 0);
      _defineProperty4(this, "computed", void 0);
      _defineProperty4(this, "event", { type: "" });
      _defineProperty4(this, "previousEvent", { type: "" });
      _defineProperty4(this, "effects", /* @__PURE__ */ new Map());
      _defineProperty4(this, "replaceTracker", createReplaceTracker());
      _defineProperty4(this, "transition", null);
      _defineProperty4(this, "cleanups", []);
      _defineProperty4(this, "subscriptions", []);
      _defineProperty4(this, "userProps", void 0);
      _defineProperty4(this, "userPropsSources", []);
      _defineProperty4(this, "getUserProps", () => {
        let props = this.userProps;
        for (const source of this.userPropsSources) {
          const next2 = runIfFn(source);
          props = props ? mergeMachineProps(props, next2) : next2;
        }
        return props;
      });
      _defineProperty4(this, "getEvent", () => ({
        ...this.event,
        current: () => this.event,
        previous: () => this.previousEvent
      }));
      _defineProperty4(this, "getState", () => ({
        ...this.state,
        matches: (...values) => values.some((value) => matchesState(this.state.get(), value)),
        hasTag: (tag) => hasTag(this.machine, this.state.get(), tag)
      }));
      _defineProperty4(this, "debug", (...args) => {
        if (this.machine.debug) console.log(...args);
      });
      _defineProperty4(this, "notify", () => {
        this.publish();
      });
      _defineProperty4(this, "send", (event) => {
        if (this.status !== MachineStatus.Started) {
          this.pendingEvents?.push(event);
          return;
        }
        const key = event?.replaces;
        const token = key ? this.replaceTracker.claim(key) : void 0;
        queueMicrotask(() => {
          if (!event) return;
          if (key && token && this.replaceTracker.isReplaced(key, token)) return;
          this.previousEvent = this.event;
          this.event = event;
          this.debug("send", event);
          let currentState = this.state.get();
          const eventType = event.type;
          const { transitions, source } = findTransition(this.machine, currentState, eventType);
          const transition = this.choose(transitions);
          if (!transition) return;
          this.transition = transition;
          const target = resolveStateValue(this.machine, transition.target ?? currentState, source);
          this.debug("transition", transition);
          if (target !== currentState) this.state.set(target);
          else if (transition.reenter) this.state.invoke(currentState, currentState);
          else this.action(transition.actions);
        });
      });
      _defineProperty4(this, "action", (keys2) => {
        const strs = isFunction(keys2) ? keys2(this.getParams()) : keys2;
        if (!strs) return;
        const fns = strs.map((s) => {
          const fn = this.machine.implementations?.actions?.[s];
          if (!fn) warn(`[zag-js] No implementation found for action "${JSON.stringify(s)}"`);
          return fn;
        });
        for (const fn of fns) fn?.(this.getParams());
      });
      _defineProperty4(this, "guard", (str) => {
        if (isFunction(str)) return str(this.getParams());
        const fn = this.machine.implementations?.guards?.[str];
        if (!fn) warn(`[zag-js] No implementation found for guard "${JSON.stringify(str)}"`);
        return fn?.(this.getParams());
      });
      _defineProperty4(this, "effect", (keys2) => {
        const strs = isFunction(keys2) ? keys2(this.getParams()) : keys2;
        if (!strs) return;
        const fns = strs.map((s) => {
          const fn = this.machine.implementations?.effects?.[s];
          if (!fn) warn(`[zag-js] No implementation found for effect "${JSON.stringify(s)}"`);
          return fn;
        });
        const cleanups = [];
        for (const fn of fns) {
          const cleanup = fn?.(this.getParams());
          if (cleanup) cleanups.push(cleanup);
        }
        return () => cleanups.forEach((fn) => fn?.());
      });
      _defineProperty4(this, "choose", (transitions) => {
        return toArray(transitions).find((t) => {
          let result = !t.guard;
          if (isString(t.guard)) result = !!this.guard(t.guard);
          else if (isFunction(t.guard)) result = t.guard(this.getParams());
          return result;
        });
      });
      _defineProperty4(this, "subscribe", (fn) => {
        this.subscriptions.push(fn);
        return () => {
          const index = this.subscriptions.indexOf(fn);
          if (index > -1) this.subscriptions.splice(index, 1);
        };
      });
      _defineProperty4(this, "status", MachineStatus.NotStarted);
      _defineProperty4(this, "pendingEvents", []);
      _defineProperty4(this, "publish", () => {
        this.callTrackers();
        this.subscriptions.forEach((fn) => fn(this.service));
      });
      _defineProperty4(this, "trackers", []);
      _defineProperty4(this, "setupTrackers", () => {
        this.machine.watch?.(this.getParams());
      });
      _defineProperty4(this, "callTrackers", () => {
        this.trackers.forEach(({ deps, fn }) => {
          const next2 = deps.map((dep) => dep());
          if (!isEqual2(fn.prev, next2)) {
            fn();
            fn.prev = next2;
          }
        });
      });
      _defineProperty4(this, "getParams", () => ({
        state: this.getState(),
        context: this.context,
        event: this.getEvent(),
        prop: this.prop,
        send: this.send,
        action: this.action,
        guard: this.guard,
        track: (deps, fn) => {
          fn.prev = deps.map((dep) => dep());
          this.trackers.push({
            deps,
            fn
          });
        },
        refs: this.refs,
        computed: this.computed,
        flush: identity,
        scope: this.scope,
        choose: this.choose
      }));
      if (isFunction(userProps)) this.userPropsSources.push(userProps);
      else this.userProps = userProps;
      const { id, ids, getRootNode: getRootNode2 } = runIfFn(userProps);
      this.scope = createScope({
        id,
        ids,
        getRootNode: getRootNode2
      });
      const prop = (key) => {
        const __props = this.getUserProps();
        return (machine4.props?.({
          props: compact(__props),
          scope: this.scope
        }) ?? __props)[key];
      };
      this.prop = prop;
      const context = machine4.context?.({
        prop,
        bindable,
        scope: this.scope,
        flush(fn) {
          queueMicrotask(fn);
        },
        getContext() {
          return ctx;
        },
        getComputed() {
          return computed;
        },
        getRefs() {
          return refs;
        },
        getEvent: this.getEvent.bind(this)
      });
      if (context) Object.values(context).forEach((item) => {
        const unsub = subscribe(item.ref, () => this.notify());
        this.cleanups.push(unsub);
      });
      const ctx = {
        get(key) {
          return context?.[key].get();
        },
        set(key, value) {
          context?.[key].set(value);
        },
        initial(key) {
          return context?.[key].initial;
        },
        hash(key) {
          const current = context?.[key].get();
          return context?.[key].hash(current);
        }
      };
      this.context = ctx;
      const computed = (key) => {
        ensure(machine4.computed, () => `[zag-js] No computed object found on machine`);
        return machine4.computed[key]({
          context: ctx,
          event: this.getEvent(),
          prop,
          refs: this.refs,
          scope: this.scope,
          computed
        });
      };
      this.computed = computed;
      const refs = createRefs(machine4.refs?.({
        prop,
        context: ctx
      }) ?? {});
      this.refs = refs;
      const state2 = bindable(() => ({
        defaultValue: resolveStateValue(machine4, machine4.initialState({ prop })),
        onChange: (nextState, prevState) => {
          const { exiting, entering } = getExitEnterStates(this.machine, prevState, nextState, this.transition?.reenter);
          exiting.forEach((item) => {
            this.effects.get(item.path)?.();
            this.effects.delete(item.path);
          });
          exiting.forEach((item) => {
            this.action(item.state?.exit);
          });
          this.action(this.transition?.actions);
          entering.forEach((item) => {
            const cleanup = this.effect(item.state?.effects);
            if (cleanup) {
              const existing = this.effects.get(item.path);
              this.effects.set(item.path, existing ? callAll(existing, cleanup) : cleanup);
            }
          });
          if (prevState === INIT_STATE) {
            this.action(machine4.entry);
            const cleanup = this.effect(machine4.effects);
            if (cleanup) {
              const existing = this.effects.get(INIT_STATE);
              this.effects.set(INIT_STATE, existing ? callAll(existing, cleanup) : cleanup);
            }
          }
          entering.forEach((item) => {
            this.action(item.state?.entry);
          });
        }
      }));
      this.state = state2;
      this.cleanups.push(subscribe(this.state.ref, () => this.notify()));
    }
    updateProps(newProps) {
      const sources = this.userPropsSources;
      if (isFunction(newProps)) sources.push(newProps);
      else if (sources.length === 0) this.userProps = mergeMachineProps(this.userProps, newProps);
      else {
        const lastIndex = sources.length - 1;
        const previous = sources[lastIndex];
        if (isFunction(previous)) {
          const patch = mergeMachineProps({}, newProps);
          if (patch && Object.keys(patch).length > 0) sources.push(patch);
        } else sources[lastIndex] = mergeMachineProps(previous, newProps);
      }
      this.notify();
    }
    start() {
      this.status = MachineStatus.Started;
      this.debug("initializing...");
      this.state.invoke(this.state.initial, INIT_STATE);
      this.setupTrackers();
      const pendingEvents = this.pendingEvents;
      this.pendingEvents = null;
      pendingEvents?.forEach((event) => this.send(event));
    }
    stop() {
      this.effects.forEach((fn) => fn?.());
      this.effects.clear();
      this.transition = null;
      this.action(this.machine.exit);
      this.cleanups.forEach((unsub) => unsub());
      this.cleanups = [];
      this.subscriptions = [];
      this.status = MachineStatus.Stopped;
      this.debug("unmounting...");
    }
    get service() {
      return {
        state: this.getState(),
        send: this.send,
        context: this.context,
        prop: this.prop,
        scope: this.scope,
        refs: this.refs,
        computed: this.computed,
        event: this.getEvent(),
        getStatus: () => this.status
      };
    }
  };

  // behavior/src/behavior.js
  var q = (root, sel) => root.querySelector(sel);
  var qa = (root, sel) => Array.from(root.querySelectorAll(sel));
  var part = (name) => `[data-part="${name}"]`;
  function mountParts(pairs) {
    const out = [];
    for (const [el, props] of pairs) if (el && props) out.push(spreadProps(el, props));
    return out;
  }
  function mountDialog(root) {
    const trigger = q(root, part("trigger"));
    const backdrop = q(root, part("backdrop"));
    const positioner = q(root, part("positioner"));
    const content = q(root, part("content"));
    if (!content) return null;
    const machine4 = new VanillaMachine(machine, {
      id: root.id || void 0,
      role: "dialog",
      modal: true,
      preventScroll: true,
      restoreFocus: true
    });
    const render = () => {
      const api = connect(machine4.service, normalizeProps);
      mountParts([
        [trigger, api.getTriggerProps()],
        [backdrop, api.getBackdropProps()],
        [positioner, api.getPositionerProps()],
        [content, api.getContentProps()],
        [q(root, part("title")), api.getTitleProps()],
        [q(root, part("description")), api.getDescriptionProps()],
        [q(root, part("closeTrigger")), api.getCloseTriggerProps()]
      ]);
      root.dataset.state = api.open ? "open" : "closed";
    };
    machine4.start();
    machine4.subscribe(render);
    render();
    return {
      render,
      open: () => machine4.send({ type: "OPEN" }),
      close: () => machine4.send({ type: "CLOSE" })
    };
  }
  function mountSelect(root) {
    const input = q(root, part("input"));
    const trigger = q(root, part("trigger"));
    const positioner = q(root, part("positioner"));
    const content = q(root, part("content"));
    if (!input || !content) return null;
    const nodes = qa(root, part("item"));
    const items = nodes.map((li) => ({
      label: (q(li, part("itemText")) || li).textContent.trim(),
      value: li.dataset.value || li.textContent.trim()
    }));
    const collection2 = new ListCollection({ items });
    const initial = root.dataset.value;
    const machine4 = new VanillaMachine(machine2, {
      id: root.id || void 0,
      collection: collection2,
      readonly: true,
      inputBehavior: "none",
      defaultValue: initial ? [initial] : [],
      positioning: {
        placement: "bottom-start",
        sameWidth: true,
        gutter: 4,
        // 锚点用整条控件，不用那颗 5px 宽的箭头按钮
        getAnchorElement: () => q(root, part("control"))
      },
      onValueChange: ({ value }) => {
        root.dataset.value = value[0] ?? "";
      }
    });
    let isOpen = false;
    const render = () => {
      const api = connect2(machine4.service, normalizeProps);
      isOpen = api.open;
      mountParts([
        [input, api.getInputProps()],
        [trigger, api.getTriggerProps()],
        [positioner, api.getPositionerProps()],
        [content, api.getContentProps()]
      ]);
      api.collection.items.forEach((item, i) => {
        const li = nodes[i];
        if (!li) return;
        mountParts([
          [li, api.getItemProps({ item })],
          [q(li, part("itemText")), api.getItemTextProps({ item })],
          [q(li, part("itemIndicator")), api.getItemIndicatorProps({ item })]
        ]);
      });
      const selected = api.value;
      input.value = collection2.items.filter((it) => selected.includes(it.value)).map((it) => it.label).join(", ");
      root.dataset.state = api.open ? "open" : "closed";
    };
    machine4.start();
    machine4.subscribe(render);
    render();
    const control = q(root, part("control"));
    if (control) {
      control.addEventListener("click", (e) => {
        if (trigger && trigger.contains(e.target)) return;
        if (!isOpen) machine4.send({ type: "OPEN" });
      });
    }
    return { render, open: () => machine4.send({ type: "OPEN" }), close: () => machine4.send({ type: "CLOSE" }) };
  }
  function mountDatePicker(root) {
    const input = q(root, part("input"));
    const trigger = q(root, part("trigger"));
    const positioner = q(root, part("positioner"));
    const content = q(root, part("content"));
    const body = q(root, part("tableBody"));
    const title = q(root, part("viewTrigger")) || q(root, ".ds-calendar__title");
    if (!input || !content || !body) return null;
    const initial = root.dataset.value;
    let current = initial ? [$58246871e4652552$export$6b862160d295c8e(initial)] : [];
    const machine4 = new VanillaMachine(machine3, {
      id: root.id || void 0,
      selectionMode: "single",
      closeOnSelect: true,
      locale: "zh-CN",
      timeZone: "Asia/Shanghai",
      placeholder: "\u9009\u62E9\u65E5\u671F",
      value: initial ? [$58246871e4652552$export$6b862160d295c8e(initial)] : [],
      positioning: {
        placement: "bottom-end",
        gutter: 4,
        getAnchorElement: () => q(root, part("control"))
      },
      onValueChange: ({ value }) => {
        if (!userActing) {
          if (JSON.stringify(value.map(String)) !== JSON.stringify(current.map(String))) {
            machine4.updateProps({ value: current });
          }
          return;
        }
        current = value;
        root.dataset.value = value[0] ? value[0].toString() : "";
        input.value = root.dataset.value;
      }
    });
    let isOpen = false;
    let userActing = false;
    let wasOpen = false;
    const markActing = () => {
      userActing = true;
    };
    const render = () => {
      const api = connect3(machine4.service, normalizeProps);
      isOpen = api.open;
      if (api.open && !wasOpen) userActing = false;
      wasOpen = api.open;
      mountParts([
        [input, api.getInputProps()],
        [trigger, api.getTriggerProps()],
        [positioner, api.getPositionerProps()],
        [content, api.getContentProps()],
        [q(root, part("view")), api.getViewProps()],
        [q(root, part("viewControl")), api.getViewControlProps()],
        [q(root, part("prevTrigger")), api.getPrevTriggerProps()],
        [q(root, part("nextTrigger")), api.getNextTriggerProps()],
        [q(root, part("table")), api.getTableProps()],
        [q(root, part("tableHeader")), api.getTableHeaderProps()]
      ]);
      if (title) title.textContent = api.visibleRangeText?.formatted ?? "";
      const rows = api.weeks.map((week) => {
        const tr = document.createElement("tr");
        spreadProps(tr, api.getTableRowProps());
        for (const date of week) {
          const td = document.createElement("td");
          spreadProps(td, api.getDayTableCellProps({ value: date }));
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ds-calendar__day";
          btn.textContent = String(date.day);
          spreadProps(btn, api.getDayTableCellTriggerProps({ value: date }));
          td.appendChild(btn);
          tr.appendChild(td);
        }
        return tr;
      });
      body.replaceChildren(...rows);
      const focusTarget = body.querySelector("[data-focus]");
      if (root.dataset.state === "open" && focusTarget && !content.contains(document.activeElement)) {
        focusTarget.focus();
      }
      if (!root.dataset.value && api.value?.[0]) root.dataset.value = api.value[0].toString();
      input.value = root.dataset.value || "";
      root.dataset.state = api.open ? "open" : "closed";
    };
    const panel = positioner || content;
    panel.addEventListener("pointerdown", markActing, true);
    panel.addEventListener("keydown", markActing, true);
    machine4.start();
    machine4.subscribe(render);
    render();
    const control = q(root, part("control"));
    if (control) {
      control.addEventListener("click", (e) => {
        if (trigger && trigger.contains(e.target)) return;
        if (!isOpen) machine4.send({ type: "OPEN" });
      });
    }
    return { render, open: () => machine4.send({ type: "OPEN" }), close: () => machine4.send({ type: "CLOSE" }) };
  }
  var MOUNTERS = { dialog: mountDialog, select: mountSelect, datepicker: mountDatePicker };
  function initAll(root) {
    const scope = root || document;
    qa(scope, "[data-behavior]").forEach((el) => {
      const mount = MOUNTERS[el.dataset.behavior];
      if (!mount || el.dataset.dsReady) return;
      el.dataset.dsReady = el.dataset.behavior;
      const ctrl = mount(el);
      if (ctrl) el.__dsCtrl = ctrl;
    });
  }
  function openDialog(id) {
    if (globalThis.__dsNoAutoInit) return null;
    const el = typeof id === "string" ? document.getElementById(id) : id;
    if (!el) return null;
    if (!el.dataset.dsReady) initAll(document);
    el.__dsCtrl?.open();
    return el;
  }
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const open = t.closest("[data-dialog-open]");
    if (open) openDialog(open.dataset.dialogOpen);
    const close = t.closest("[data-dialog-close]");
    if (close) close.closest("[data-behavior='dialog']")?.__dsCtrl?.close();
  });
  globalThis.DSBehavior = { initAll, openDialog, mountDialog, mountSelect, mountDatePicker };
  if (new URLSearchParams(location.search).get("disable") === "1") globalThis.__dsNoAutoInit = true;
  var boot = () => {
    if (globalThis.__dsNoAutoInit) return;
    initAll(document);
  };
  if (document.readyState !== "loading") boot();
  else document.addEventListener("DOMContentLoaded", boot);
})();
