Pod::Spec.new do |s|
  s.name           = 'Dictation'
  s.version        = '0.0.0'
  s.summary        = 'On-device dictation into the composer (V3-A10).'
  s.author         = 'Ivan Baev'
  s.homepage       = 'https://github.com/IvanBBaev/remote-control'
  s.license        = 'MIT'
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'AVFoundation', 'Speech'

  s.source_files = '**/*.swift'
end
