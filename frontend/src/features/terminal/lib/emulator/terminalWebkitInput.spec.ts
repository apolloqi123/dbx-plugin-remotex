import { describe, expect, it } from "vitest";
import { createWebkitInputController, isMacWebkitInputFallbackRequired } from "./terminalWebkitInput";

const keydown = (key: string, keyCode: number, at: number, isComposing = false) => ({
  key,
  keyCode,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing,
  at,
});
const input = (data: string, at: number, isComposing = false) => ({ data, inputType: "insertText", isComposing, at });

describe("macOS WebKit terminal input fallback", () => {
  it("emits every character when input precedes keyCode=229 keydown", () => {
    const controller = createWebkitInputController();

    expect(controller.input(input("c", 10))).toBe("c");
    expect(controller.keydown(keydown("c", 229, 11))).toBe("suppress");
    expect(controller.input(input("l", 40))).toBe("l");
    expect(controller.keydown(keydown("l", 229, 41))).toBe("suppress");
    expect(controller.input(input("e", 70))).toBe("e");
    expect(controller.keydown(keydown("e", 229, 71))).toBe("suppress");
  });

  it("handles keyCode=229 before input without starting xterm's deferred diff", () => {
    const controller = createWebkitInputController();

    expect(controller.keydown(keydown("x", 229, 10))).toBe("suppress");
    expect(controller.input(input("x", 11))).toBe("x");
  });

  it("leaves normal keydown-first input on xterm's path", () => {
    const controller = createWebkitInputController();

    expect(controller.keydown(keydown("a", 65, 10))).toBe("pass");
    expect(controller.input(input("a", 11))).toBeUndefined();
    expect(controller.keydown(keydown("b", 66, 20))).toBe("pass");
    expect(controller.input(input("b", 21))).toBeUndefined();
  });

  it("does not intercept real composition input or its immediate commit", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();

    expect(controller.keydown(keydown("a", 229, 10, true))).toBe("pass");
    expect(controller.input(input("a", 11, true))).toBeUndefined();
    controller.compositionEnd(20);
    // Within the 5 ms settle window the adapter still stays quiet.
    expect(controller.input(input("a", 21))).toBeUndefined();
  });

  it("suppresses IME-commit ASCII inserts after CJK-to-English switch", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();

    // Simulate typing "dock" while the CJK IME is active: each keystroke
    // arrives as keyCode=229 with isComposing=true.
    for (const ch of "dock") {
      expect(controller.keydown(keydown(ch, 229, 10, true))).toBe("pass");
      expect(controller.input(input(ch, 11, true))).toBeUndefined();
    }

    // User switches to English — composition ends.
    controller.compositionEnd(20);

    // The IME fires insertText input events for the already-committed ASCII
    // characters.  xterm's own IME path emits the full string through onData,
    // so the adapter must suppress these duplicates.
    expect(controller.input(input("d", 30))).toBeUndefined();
    expect(controller.input(input("o", 35))).toBeUndefined();
    expect(controller.input(input("c", 40))).toBeUndefined();
    expect(controller.input(input("k", 45))).toBeUndefined();

    // After the suppression window, normal typing resumes.
    expect(controller.keydown(keydown("x", 88, 200))).toBe("pass");
    expect(controller.input(input("x", 201))).toBeUndefined();
  });

  it("suppresses xterm input processing after CJK IME commit", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    for (const ch of "dock") {
      controller.keydown(keydown(ch, 229, 10, true));
    }
    controller.compositionEnd(20);

    // Within the suppression window, xterm's own input processing should be
    // suppressed to prevent double-emission.
    expect(controller.shouldSuppressXtermInput(30)).toBe(true);
    expect(controller.shouldSuppressXtermInput(90)).toBe(true);

    // After the window, xterm should process normally.
    expect(controller.shouldSuppressXtermInput(200)).toBe(false);
  });

  it("does not suppress xterm input without IME keydowns during composition", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    controller.compositionEnd(10);

    // No keyCode=229 keydowns during composition — xterm should not be suppressed.
    expect(controller.shouldSuppressXtermInput(50)).toBe(false);
  });

  it("does not suppress normal typing right after compositionEnd without IME keydowns", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    controller.compositionEnd(10);

    // No keyCode=229 keydowns happened during composition, so the adapter
    // should NOT suppress — the user is genuinely typing after the switch.
    expect(controller.keydown(keydown("a", 65, 50))).toBe("pass");
    expect(controller.input(input("a", 51))).toBeUndefined();
  });

  it("normalizes WebKit non-breaking space and ignores shortcuts/non-ASCII text", () => {
    const controller = createWebkitInputController();

    expect(controller.input(input("\u00a0", 10))).toBe(" ");
    expect(controller.keydown({ ...keydown("v", 229, 20), metaKey: true })).toBe("pass");
    expect(controller.input(input("你", 30))).toBeUndefined();
  });

  it("only enables the adapter on macOS", () => {
    expect(isMacWebkitInputFallbackRequired("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(true);
    expect(isMacWebkitInputFallbackRequired("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(false);
  });
});

describe("IME commit duplication regression (dockdock)", () => {
  it("suppresses keyCode=229 keydown with a non-letter Process key after compositionEnd", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    for (const ch of "dock") expect(controller.keydown(keydown(ch, 229, 10, true))).toBe("pass");
    controller.compositionEnd(20);

    // Browser delivers a Process/Unidentified keydown after the commit; xterm
    // would arm _handleAnyTextareaChanges on it and re-emit the textarea value.
    const processKey = { ...keydown("Process", 229, 40), isComposing: false };
    expect(controller.keydown(processKey)).toBe("suppress");
    // No duplicate insertText is emitted either.
    expect(controller.input(input("d", 45))).toBeUndefined();
    expect(controller.input(input("o", 46))).toBeUndefined();
  });

  it("keeps suppressing xterm input during an active composition", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    expect(controller.shouldSuppressXtermInput(30)).toBe(true);
  });

  it("only allows textarea clearing after xterm's post-composition timer has run", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    controller.compositionEnd(20);
    expect(controller.isPastCompositionSettle(21)).toBe(false);
    expect(controller.isPastCompositionSettle(40)).toBe(true);
  });
});

describe("Caps Lock mid-composition regression", () => {
  it("suppresses Caps Lock keydown during composition without emitting the pre-edit", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    // Pinyin pre-edit keystrokes: nothing may reach the PTY.
    expect(controller.keydown(keydown("n", 229, 10, true))).toBe("pass");
    expect(controller.input(input("n", 11, true))).toBeUndefined();

    // Every non-229 keydown during composition must be swallowed: xterm's
    // CompositionHelper finalizes any keydown it doesn't recognise and sends
    // the uncommitted pre-edit to the PTY. Covers the real WKWebView Caps Lock
    // shapes (keyCode 57 with empty code, Process/Unidentified, code only) as
    // well as any other stray key (F1, Escape, Meta ...).
    expect(controller.keydown(keydown("CapsLock", 20, 20, true))).toBe("suppress");
    expect(controller.keydown({ ...keydown("Unidentified", 57, 22, true), code: "CapsLock" })).toBe("suppress");
    expect(controller.keydown(keydown("Unidentified", 57, 23, true))).toBe("suppress");
    expect(controller.keydown({ ...keydown("Unidentified", 0, 24, true), code: "CapsLock" })).toBe("suppress");
    expect(controller.keydown(keydown("Process", 57, 25, true))).toBe("suppress");
    expect(controller.keydown(keydown("F1", 112, 26, true))).toBe("suppress");
    expect(controller.keydown(keydown("Escape", 27, 27, true))).toBe("suppress");
    expect(controller.keydown(keydown("Meta", 91, 28, true))).toBe("suppress");
    // Shift/Ctrl/Alt are safe to pass (xterm ignores them while composing).
    expect(controller.keydown(keydown("Shift", 16, 29, true))).toBe("pass");

    // Keyup of Caps Lock must not reach xterm or trigger a second commit; the
    // fallback only intercepts keydown, and the controller ignores keyups.
    expect(controller.keydown(keydown("Unidentified", 57, 30))).toBe("suppress");

    // Pre-edit stays in the textarea; the adapter never emits intermediate chars.
    expect(controller.input(input("ni", 31, true))).toBeUndefined();
    expect(controller.shouldSuppressXtermInput(32)).toBe(true);
  });

  it("suppresses Caps Lock keydown in the post-commit window, then passes it", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    expect(controller.keydown(keydown("CapsLock", 20, 15, true))).toBe("suppress");
    controller.compositionEnd(20);

    // A stray Caps Lock keydown right after compositionend would re-enter
    // xterm's composition helper while _isSendingComposition is true.
    expect(controller.keydown(keydown("CapsLock", 20, 30))).toBe("suppress");
    expect(controller.keydown(keydown("CapsLock", 20, 99))).toBe("suppress");

    // Outside the window, lock keys go back to xterm's normal path.
    expect(controller.keydown(keydown("CapsLock", 20, 150))).toBe("pass");
    expect(controller.keydown(keydown("Unidentified", 57, 151))).toBe("pass");
  });

  it("suppresses non-229 keydowns in the post-commit settle window", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    controller.compositionEnd(20);
    // A keydown right after compositionend (before xterm's 0ms timer emits the
    // commit) would cancel _isSendingComposition and finalize synchronously.
    expect(controller.keydown(keydown("CapsLock", 20, 22))).toBe("suppress");
    expect(controller.keydown(keydown("Unidentified", 57, 24))).toBe("suppress");
    // After the settle window normal keys pass again.
    expect(controller.keydown(keydown("F1", 112, 60))).toBe("pass");
  });

  it("treats keyCode 57 as Caps Lock unless it is the printable 9 key", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    expect(controller.keydown(keydown("Unidentified", 57, 10, true))).toBe("suppress");
    expect(controller.keydown(keydown("9", 57, 11, true))).toBe("suppress"); // still composing
    controller.compositionEnd(20);
    // Outside composition, 57 with key "9" is a normal digit and passes.
    expect(controller.keydown(keydown("9", 57, 200))).toBe("pass");
    // Inside the post-commit window even "9" is swallowed.
    controller.compositionStart();
    controller.compositionEnd(300);
    expect(controller.keydown(keydown("9", 57, 302))).toBe("suppress");
  });

  it("still emits a genuine IME commit exactly once after Caps Lock is pressed", () => {
    const controller = createWebkitInputController();
    controller.compositionStart();
    expect(controller.keydown(keydown("n", 229, 9, true))).toBe("pass");
    expect(controller.input(input("ni", 10, true))).toBeUndefined();
    expect(controller.keydown(keydown("CapsLock", 20, 15, true))).toBe("suppress");
    // IME genuinely commits (compositionend) once the composition is broken.
    controller.compositionEnd(20);
    // The committed text is emitted by xterm's compositionend timer, never by
    // the adapter; the adapter does not re-emit the commit.
    expect(controller.input(input("你", 25))).toBeUndefined();
    expect(controller.shouldSuppressXtermInput(25)).toBe(true);
    // Within the settle window, xterm's own input processing is suppressed so
    // the committed text is not doubled.
    expect(controller.input(input("n", 30))).toBeUndefined();
    // Typing resumes normally after the window.
    expect(controller.keydown(keydown("a", 65, 200))).toBe("pass");
    expect(controller.input(input("a", 201))).toBeUndefined();
  });
});
