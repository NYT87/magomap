/**
 * The extension's id, fixed by the public `key` in manifest.json. magomap's web page uses it
 * to reach the extension (`chrome.runtime.sendMessage(EXTENSION_ID, …)`). A test recomputes
 * it from the key.
 */
export const EXTENSION_ID = "eccgkehfioodkgllihgbgkgfcifmghif";

/**
 * The dev build's own public key (`build:dev`), so loading it unpacked never replaces the
 * release. No private key exists: an unpacked extension needs only this.
 */
export const DEV_EXTENSION_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAx7wEwxVvJzQ6wxDKErvgEMGeZcPI0hj3ZuNfdVCYw2PleeT/lRkby0vYuyfTeoMR+HjZYeGf5k3qbjG0k7Tmnwo9vO6469nv5GaJe3/onSL9jaxIJZLTB1K91KitkZwYh5ODwEqp/tpLxs5vsrmkQ7qqb+AYa1FV3mP+vzeu8kXev9Rwb3+VexsQlkK2zBfCWVi/f9JbxxFEgepOLCZLq9341cVWGTfjMspoHbWQTGT5RhzTQvpCV7Oz3+G70qerl5rCDbEf23BLGJEdpKuGmIFqUL23Er61uGOmoafIK47lnJxR/fwGf2BSgRUWxOmfrx71J2iPOvTQHSXVBbn5iQIDAQAB";
export const DEV_EXTENSION_ID = "hfdbfjjkkldiepmhpbjdjnbljcgdplge";
