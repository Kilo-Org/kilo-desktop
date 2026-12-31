import { afterEach, beforeEach } from "vitest";
import { page } from "vitest/browser";

import { toast } from "@kilo-desktop/ui/components/sonner";

import "./globals.css";

beforeEach(() => page.viewport(1280, 800));
// What the view remembers on the device would carry over too.
afterEach(() => localStorage.clear());
// Sonner's toasts are global: left up, they show in the next test.
afterEach(() => void toast.dismiss());
