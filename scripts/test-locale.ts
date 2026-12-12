// The app formats counts in the user's locale, which is right for the user. Tests read those counts
// as English digits, so they format in English whatever language the machine uses: an Arabic
// default, for one, writes ١٬٢٣٤ for 1,234.
Number.prototype.toLocaleString = function (
  this: number,
  locales?: Intl.LocalesArgument,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locales ?? 'en-US', options).format(this)
}
