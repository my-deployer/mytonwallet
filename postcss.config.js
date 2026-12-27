module.exports = {
  plugins: [
    require('postcss-smooth-corners').default({ props: /^--border-radius-(block|menu|modal|media)$/ }),
    require('autoprefixer')
  ]
}
