require 'fileutils'
require 'minitest/autorun'
require 'tmpdir'
require_relative '../store_listing'

class StoreListingTest < Minitest::Test
  Shot = Struct.new(:id, :source_file_checksum, :owner) do
    def complete?; true; end
    def delete!; owner.app_screenshots.delete(self); end
  end

  class Set
    attr_reader :app_screenshots, :uploads, :order
    def initialize
      @app_screenshots = []
      @uploads = []
    end
    def upload_screenshot(path:)
      raise 'Full screenshot set' if app_screenshots.size >= 10
      uploads << path
      shot = Shot.new("new-#{uploads.size}", Digest::MD5.file(path).hexdigest, self)
      app_screenshots << shot
      shot
    end
    def reorder_screenshots(app_screenshot_ids:); @order = app_screenshot_ids; end
  end

  def test_locked_version_stops_before_reading_or_writing_localizations
    version = Struct.new(:version_string, :app_version_state).new('2.0', 'WAITING_FOR_REVIEW')
    app = Object.new
    app.define_singleton_method(:get_edit_app_store_version) { |platform:| version }
    assert_match(/locks screenshots/, assert_raises(RuntimeError) { StoreListing.update(app, '2.0', '/unused', 'all') }.message)
    assert_match(/requested version/, assert_raises(RuntimeError) { StoreListing.update(app, '1.0', '/unused', 'text') }.message)
  end

  def test_waiting_promotional_edit_updates_only_the_exact_localization
    entry = Struct.new(:locale, :promotional_text, :changes) do
      def update(attributes:); self.changes = attributes; end
    end.new('en-US', 'old')
    version = Struct.new(:version_string, :app_version_state, :get_app_store_version_localizations).new('2.0', 'WAITING_FOR_REVIEW', [entry])
    app = Object.new
    app.define_singleton_method(:get_edit_app_store_version) { |platform:| version }
    Dir.mktmpdir do |dir|
      locale = File.join(dir, 'metadata/en-US')
      FileUtils.mkdir_p(locale)
      File.write(File.join(locale, 'promotional_text.txt'), 'new')
      File.write(File.join(locale, 'name.txt'), 'different')
      File.write(File.join(locale, 'keywords.txt'), 'é' * 51)
      StoreListing.update(app, '2.0', dir, 'promotional_text')
      assert_equal({ promotional_text: 'new' }, entry.changes)
    end
  end

  def test_new_languages_use_the_localized_name_and_reuse_app_information_created_by_apple
    entry = Struct.new(:locale, :description, :name, :subtitle, :whats_new, keyword_init: true) do
      def update(attributes:)
        attributes.each { |key, value| self[key] = value }
      end
    end
    versions = { 'en-US' => entry.new(locale: 'en-US', description: 'English') }
    information = { 'en-US' => entry.new(locale: 'en-US', name: 'Wallet') }
    version = Struct.new(:version_string, :app_version_state).new('2.0', 'PREPARE_FOR_SUBMISSION')
    version.define_singleton_method(:get_app_store_version_localizations) { versions.values }
    version.define_singleton_method(:create_app_store_version_localization) do |attributes:|
      locale = attributes.fetch(:locale)
      information[locale] = entry.new(locale: locale, name: 'Wallet', subtitle: 'English') if locale == 'pl'
      versions[locale] = entry.new(locale: locale, whats_new: attributes.fetch(:whatsNew))
    end
    info = Object.new
    info.define_singleton_method(:get_app_info_localizations) { information.values }
    info.define_singleton_method(:create_app_info_localization) do |attributes:|
      locale = attributes.fetch(:locale)
      raise 'Duplicate localization' if information.key?(locale)
      information[locale] = entry.new(locale: locale, name: attributes.fetch(:name))
    end
    app = Object.new
    app.define_singleton_method(:get_edit_app_store_version) { |platform:| version }
    app.define_singleton_method(:fetch_edit_app_info) { info }

    Dir.mktmpdir do |dir|
      write_locale(dir, 'en-US', subtitle: 'Send')
      write_locale(dir, 'pl', description: 'Opis', name: 'Portfel', subtitle: 'Wyślij')
      write_locale(dir, 'uk', description: 'Опис', name: 'Гаманець', subtitle: 'Надіслати')
      StoreListing.update(app, '2.0', dir, 'text', changelog: 'Release notes')
      assert_equal 'Wallet', information.fetch('en-US').name
      assert_equal 'Send', information.fetch('en-US').subtitle
      assert_equal 'Opis', versions.fetch('pl').description
      assert_equal 'Portfel', information.fetch('pl').name
      assert_equal 'Wyślij', information.fetch('pl').subtitle
      assert_equal 'Гаманець', information.fetch('uk').name
      assert_equal 'Надіслати', information.fetch('uk').subtitle
      assert_equal 'Release notes', versions.fetch('uk').whats_new
    end
  end

  def test_missing_app_information_needs_a_nonempty_name
    app = app_without_information('th')
    Dir.mktmpdir do |dir|
      write_locale(dir, 'th', name: '  ', subtitle: 'Send')
      error = assert_raises(RuntimeError) { StoreListing.update(app, '2.0', dir, 'text') }
      assert_match(/th.*name\.txt/, error.message)
    end
  end

  def test_app_information_read_failure_keeps_private_text_out_of_the_job
    app = app_without_information('th')
    app.fetch_edit_app_info.define_singleton_method(:get_app_info_localizations) do
      raise '[!] Rejected private listing copy'
    end
    assert_listing_failure(app, 'reading app information')
  end

  def test_rejected_app_information_reports_the_locale_without_private_text
    app = app_without_information('th')
    app.fetch_edit_app_info.define_singleton_method(:create_app_info_localization) do |attributes:|
      raise '[!] Rejected private listing copy'
    end
    assert_listing_failure(app, 'app information for th')
  end

  def test_localized_keywords_use_utf8_bytes_after_trimming
    Dir.mktmpdir do |dir|
      locale = File.join(dir, 'metadata/fr-FR')
      FileUtils.mkdir_p(locale)
      path = File.join(locale, 'keywords.txt')
      keywords = 'é' * 49 + ',x'
      File.write(path, "#{keywords}\r\n")
      assert_equal keywords, StoreListing.read_metadata(dir, 'text').fetch('fr-FR').fetch('keywords')
      File.write(path, "#{keywords}y\n")
      %w[all text].each do |mode|
        error = assert_raises(RuntimeError) { StoreListing.read_metadata(dir, mode) }
        assert_match(/fr-FR.*101 UTF-8 bytes/, error.message)
      end
    end
  end

  def test_imported_screenshot_folders_round_trip_to_the_exact_apple_display
    {
      'APP_IPHONE_67' => 'iphone',
      'APP_IPAD_PRO_3GEN_129' => 'ipad',
      'APP_IPHONE_65' => 'APP_IPHONE_65',
      'IMESSAGE_APP_IPAD_PRO_129' => 'IMESSAGE_APP_IPAD_PRO_129'
    }.each do |display, folder|
      assert_equal folder, StoreListing.screenshot_folder(display)
      assert_equal ['en-US', display, 2], StoreListing.parse_screenshot_path("en-US/#{folder}/02.png")
      assert_equal ['ru', display, 1], StoreListing.parse_screenshot_path("ru/01_#{display}.jpg")
    end
  end

  def test_invalid_screenshot_paths_are_rejected
    %w[en-US/phone/01.png en-US/ipad/1.png en-US/iphone/01.gif en-US/ipad/other/01.png].each do |path|
      assert_raises(RuntimeError) { StoreListing.parse_screenshot_path(path) }
    end
    assert_raises(RuntimeError) { StoreListing.screenshot_folder('../iphone') }
  end

  def test_full_set_reuses_existing_uploads_and_retries_from_remote_state
    Dir.mktmpdir do |dir|
      set = Set.new
      paths = 10.times.map do |index|
        path = File.join(dir, index.to_s)
        File.write(path, index.to_s)
        set.app_screenshots << Shot.new(index.to_s, "original-#{index}", set)
        path
      end
      origins = paths.to_h { |path| [Digest::MD5.file(path).hexdigest, "original-#{File.basename(path)}"] }
      StoreListing.sync_set(set, paths, origins)
      assert_empty set.uploads
      assert_nil set.order
      File.write(paths[3], 'replacement')
      paths[1], paths[2] = paths[2], paths[1]
      StoreListing.sync_set(set, paths, origins)
      assert_equal [paths[3]], set.uploads
      assert_equal %w[0 2 1 new-1 4 5 6 7 8 9], set.order
      StoreListing.sync_set(set, paths, origins)
      assert_equal 1, set.uploads.size
    end
  end

  private

  def assert_listing_failure(app, section)
    previous_summary = ENV['GITHUB_STEP_SUMMARY']
    Dir.mktmpdir do |dir|
      ENV['GITHUB_STEP_SUMMARY'] = File.join(dir, 'summary')
      write_locale(dir, 'th', name: 'Wallet')
      error = assert_raises(RuntimeError) { StoreListing.update(app, '2.0', dir, 'text') }
      assert_includes error.message, section
      assert_equal error.message, File.read(ENV['GITHUB_STEP_SUMMARY']).strip
      refute_includes error.full_message, 'private listing copy'
    end
  ensure
    ENV['GITHUB_STEP_SUMMARY'] = previous_summary
  end

  def app_without_information(locale)
    version = Struct.new(:version_string, :app_version_state, :get_app_store_version_localizations)
      .new('2.0', 'PREPARE_FOR_SUBMISSION', [Struct.new(:locale).new(locale)])
    info = Object.new
    info.define_singleton_method(:get_app_info_localizations) { [] }
    app = Object.new
    app.define_singleton_method(:get_edit_app_store_version) { |platform:| version }
    app.define_singleton_method(:fetch_edit_app_info) { info }
    app
  end

  def write_locale(directory, locale, fields)
    path = File.join(directory, 'metadata', locale)
    FileUtils.mkdir_p(path)
    fields.each { |field, value| File.write(File.join(path, "#{field}.txt"), value) }
  end
end
