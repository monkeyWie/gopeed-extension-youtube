const GopeedPlugin = require('@gopeed/rspack-plugin');

const path = require('node:path');

// Build the page script first so the extension can embed it as text.
const webview = {
  name: 'webview',
  target: 'web',
  entry: './src/lib/sabr/webview.js',
  devtool: false,
  output: {
    filename: 'bgutils.js',
    path: path.resolve(__dirname, '.generated'),
    library: { name: 'GopeedBgutils', type: 'var' },
  },
};

const extension = {
  name: 'extension',
  dependencies: ['webview'],
  target: 'web',
  entry: './src/index.js',
  output: { filename: 'index.js', iife: true },
  devtool: false,
  module: {
    rules: [
      { resourceQuery: /raw/, type: 'asset/source' },
      {
        resourceQuery: { not: [/raw/] },
        test: /\.[cm]?js$/,
        // Gopeed supports async functions but cannot parse async generators.
        loader: 'builtin:swc-loader',
        options: { jsc: { target: 'es2017' } },
      },
    ],
  },
  optimization: { splitChunks: false, runtimeChunk: false },
  plugins: [new GopeedPlugin()],
};

module.exports = [webview, extension];
