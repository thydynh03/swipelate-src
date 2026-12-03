// ignore: unused_import
import 'package:intl/intl.dart' as intl;
import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for English (`en`).
class AppLocalizationsEn extends AppLocalizations {
  AppLocalizationsEn([String locale = 'en']) : super(locale);

  @override
  String get serviceDisabled =>
      'Mobile service is not enabled on the server yet. Try again later.';

  @override
  String get quotaExceeded =>
      'The online limit has been reached or too many requests were sent. Try again later. To translate English–Vietnamese, use the offline pack or download it in Settings.';

  @override
  String get serverUnavailable =>
      'The server is temporarily unavailable. Try again later.';

  @override
  String get serviceUnavailable => 'The service is temporarily unavailable.';

  @override
  String get networkError =>
      'Cannot connect to the service. Check your internet connection and try again.';

  @override
  String get polishCheckError => 'Cannot check the writing service. Try again.';

  @override
  String get invalidResponse => 'The service returned an invalid result.';

  @override
  String get incompleteResponse => 'The service returned an incomplete result.';

  @override
  String get missingOfflinePack =>
      'Online translation is unavailable. Open Settings and download the English–Vietnamese pack when connected to translate offline.';

  @override
  String get unsupportedOffline =>
      'The offline pack supports English to Vietnamese and Vietnamese to English.';

  @override
  String get packDownloadError =>
      'The language pack download did not finish. Try again.';

  @override
  String get packDeleteError =>
      'Cannot delete the English–Vietnamese pack. Try again.';

  @override
  String get scriptJapanese => 'Japanese';

  @override
  String get scriptKorean => 'Korean';

  @override
  String get languageVietnamese => 'Vietnamese';

  @override
  String get languageEnglish => 'English';

  @override
  String get languageJapanese => 'Japanese';

  @override
  String get languageChineseSimplified => 'Chinese (Simplified)';

  @override
  String get languageChineseTraditional => 'Chinese (Traditional)';

  @override
  String get languageKorean => 'Korean';

  @override
  String get languageFrench => 'French';

  @override
  String get languageGerman => 'German';

  @override
  String get languageThai => 'Thai';

  @override
  String get languageSpanish => 'Spanish';

  @override
  String get settings => 'Settings';

  @override
  String get translate => 'Translate';

  @override
  String get reader => 'Read web';

  @override
  String get polish => 'Polish';

  @override
  String get savePreferenceError => 'Cannot save your choice. Try again.';

  @override
  String get onboardingTitle => 'Understand anywhere';

  @override
  String get onboardingDescription =>
      'Translate text, read web pages and recognize text in images with Swipelate.';

  @override
  String get onboardingSelectTitle => 'Select text to translate';

  @override
  String get onboardingSelectDescription =>
      'In another app, select text and choose Swipelate from the menu. You can also share text or images to Swipelate.';

  @override
  String get onboardingOfflineTitle => 'Ready without a connection';

  @override
  String get onboardingOfflineDescription =>
      'Open Settings to download the English–Vietnamese pack, about 30 MB, when connected. The app uses it automatically when online translation is unavailable.';

  @override
  String get skip => 'Skip';

  @override
  String get getStarted => 'Get started';

  @override
  String get continueAction => 'Continue';

  @override
  String get noSharedText => 'No text received yet.';

  @override
  String get noSelectedImageText => 'No image text selected yet.';

  @override
  String get operationError => 'The action did not finish. Try again.';

  @override
  String get closeReturnSemantics => 'Close and return to the previous app';

  @override
  String get translateWithSwipelate => 'Translate with Swipelate';

  @override
  String get closeReturn => 'Close and return';

  @override
  String get translating => 'Translating…';

  @override
  String get openInApp => 'Open in app';

  @override
  String get pageOpenError =>
      'Cannot open the page. Check the address and your connection.';

  @override
  String get invalidUrl =>
      'Enter a valid HTTPS address, such as example.com/chapter';

  @override
  String get translationModeError =>
      'Cannot change translation mode. Try again.';

  @override
  String get viewModeError => 'Cannot change the view. Try again.';

  @override
  String get paragraphTooLong =>
      'This paragraph is too long. Select and share part of the text.';

  @override
  String get pageReadError => 'Cannot read the page content. Try again.';

  @override
  String get imageDownloadError => 'Cannot download the image. Try again.';

  @override
  String get imageDecodeError => 'Cannot decode the image. Try again.';

  @override
  String get webAddress => 'Web address';

  @override
  String get openLink => 'Open link';

  @override
  String get loadingPageLabel => 'Loading page';

  @override
  String get translateOnScroll => 'Translate on scroll';

  @override
  String get loadingPage => 'Loading page…';

  @override
  String get unsupportedPage =>
      'This page does not support translation on scroll yet';

  @override
  String get scrollTranslationOn => 'On · translates content as you scroll';

  @override
  String get scrollTranslationOff => 'Off · original text only';

  @override
  String get translatingContentLabel => 'Translating content';

  @override
  String get translatingContent => 'Translating content…';

  @override
  String get bilingual => 'Bilingual';

  @override
  String get original => 'Original';

  @override
  String get imageText => 'Text in image';

  @override
  String get retryImages => 'Retry untranslated images';

  @override
  String get retry => 'Try again';

  @override
  String get untestedPage =>
      'This page has not been tested. Share text or use a screenshot to translate.';

  @override
  String get readerTitle => 'Keep reading in\nVietnamese.';

  @override
  String get readerDescription =>
      'Translation on scroll supports the sample chapter and tested pages. On other pages, select text or share a screenshot to translate.';

  @override
  String get openSample => 'Open sample chapter';

  @override
  String get pasteTooLong =>
      'The text exceeds 5,000 characters. Split it before pasting.';

  @override
  String get clipboardEmpty => 'The clipboard has no text.';

  @override
  String get clipboardReadError => 'Cannot read the clipboard.';

  @override
  String get cameraDenied =>
      'Camera permission is not granted. Open system Settings > Swipelate > Permissions to allow the camera, or choose an image from your gallery.';

  @override
  String get imagePickError => 'Cannot open the image. Choose it again.';

  @override
  String get quickTranslate => 'Quick translation';

  @override
  String get translateDescription =>
      'Type or paste text. The translation appears when you stop typing.';

  @override
  String get paste => 'Paste';

  @override
  String get chooseImage => 'Choose image';

  @override
  String get takePhoto => 'Take photo';

  @override
  String get clearText => 'Clear text';

  @override
  String get translateWithGoogle => 'Translate with Google';

  @override
  String get selectionHint =>
      'You can also select text in another app and choose Swipelate to translate instantly.';

  @override
  String get recent => 'Recent';

  @override
  String get clearHistory => 'Clear translation history';

  @override
  String get historyLocalOnly => 'Stored only on this device.';

  @override
  String get toneFix => 'Fix errors';

  @override
  String get tonePolite => 'Polite';

  @override
  String get toneProfessional => 'Professional';

  @override
  String get toneConcise => 'Concise';

  @override
  String get toneFriendly => 'Friendly';

  @override
  String get noUsesLeft => 'You have used all available requests.';

  @override
  String get polishTooLong =>
      'Polish supports up to 1,000 characters per request.';

  @override
  String get comparisonTooLong => 'The text is too long to compare.';

  @override
  String get polishDescription =>
      'Improve your wording and check its meaning before replying.';

  @override
  String get polishDisabled =>
      'AI writing tones are temporarily unavailable. Grammar fixes are still available.';

  @override
  String get grammarProvider => 'Grammar fixes may send the draft to';

  @override
  String get grammarUnavailable =>
      'LanguageTool is unavailable. Try again later.';

  @override
  String get grammarLanguageUnavailable =>
      'LanguageTool does not support grammar fixes for this language.';

  @override
  String get checkingPolish => 'Checking the writing service…';

  @override
  String get polishNotChecked => 'The writing service could not be checked.';

  @override
  String get loadAccount => 'Load account details';

  @override
  String get trialUsedUp => 'Trial used up. See how to upgrade to Pro';

  @override
  String get signInDescription => 'Sign in with your Swipelate email.';

  @override
  String get sixDigitCode => '6-digit code';

  @override
  String get sendSignInCode => 'Send sign-in code';

  @override
  String get signIn => 'Sign in';

  @override
  String get changeEmail => 'Change email';

  @override
  String get resendCode => 'Resend code';

  @override
  String get refreshAccount => 'Refresh account';

  @override
  String get signOut => 'Sign out';

  @override
  String get upgradePro => 'Upgrade to Swipelate Pro';

  @override
  String get promoCode => 'Promo code';

  @override
  String get applyCode => 'Apply code';

  @override
  String get vietnameseDraft => 'Vietnamese draft';

  @override
  String get foreignSentence => 'Foreign-language text';

  @override
  String get draft => 'Draft';

  @override
  String get draftHint =>
      'Write your idea in Vietnamese or paste text to improve.';

  @override
  String get tone => 'Tone';

  @override
  String get polishSentence => 'Polish text';

  @override
  String get beforePolish => 'Before polishing';

  @override
  String get afterPolish => 'After polishing';

  @override
  String get reply => 'Reply';

  @override
  String get alternativeWording => 'Try another version';

  @override
  String get vietnameseMeaning => 'Vietnamese meaning';

  @override
  String get comparing => 'Comparing…';

  @override
  String get compareVietnamese => 'Check Vietnamese meaning';

  @override
  String get applyToDraft => 'Apply to draft';

  @override
  String get appliedToDraft => 'Applied to draft.';

  @override
  String get copy => 'Copy';

  @override
  String get translationTooLong =>
      'Translate up to 5,000 characters at a time.';

  @override
  String get translationError => 'Cannot translate the text yet. Try again.';

  @override
  String get textToTranslate => 'Text to translate';

  @override
  String get textInputHint => 'Type or paste text';

  @override
  String get copied => 'Copied';

  @override
  String get copyError => 'Cannot copy yet. Try again.';

  @override
  String get language => 'Language';

  @override
  String get searchLanguages => 'Search languages';

  @override
  String get noLanguages => 'No languages found.';

  @override
  String get recentlyUsed => 'Recently used';

  @override
  String get autoDetect => 'Auto-detect';

  @override
  String get sourceLanguage => 'Source language';

  @override
  String get vietnameseEnglish => 'Vietnamese / English';

  @override
  String get targetLanguage => 'Target language';

  @override
  String get swapNeedsDetection =>
      'Translate to detect the language before swapping';

  @override
  String get swapLanguages => 'Swap languages';

  @override
  String get offlineNotice =>
      'Online translation is unavailable. This translation uses the offline pack on your device.';

  @override
  String get packCheckError => 'Cannot check the language pack. Try again.';

  @override
  String get packDownloadRecovery =>
      'Cannot download the pack. Check your connection and free storage, then try again.';

  @override
  String get packDeleteRecovery => 'Cannot delete the pack. Try again.';

  @override
  String get deletePackTitle => 'Delete the English–Vietnamese pack?';

  @override
  String get deletePackDescription =>
      'You will need to download it again when connected to translate offline. Online translation will still work.';

  @override
  String get keepPack => 'Keep pack';

  @override
  String get deletePack => 'Delete pack';

  @override
  String get offlineTranslation => 'Offline translation';

  @override
  String get offlineDescription =>
      'The app tries online translation first. If the service cannot be reached, it uses the downloaded pack and labels the result.';

  @override
  String get englishVietnamese => 'English–Vietnamese';

  @override
  String get packSize => 'About 30 MB · Both directions';

  @override
  String get englishBundled =>
      'English is built in; only the Vietnamese pack needs downloading.';

  @override
  String get packTechnology => 'Powered by Google. Actual size may vary.';

  @override
  String get checkingPack => 'Checking language pack…';

  @override
  String get downloadingPack => 'Downloading English–Vietnamese pack…';

  @override
  String get deletingPack => 'Deleting English–Vietnamese pack…';

  @override
  String get packReady => 'Downloaded · Ready offline';

  @override
  String get packMissing => 'Not downloaded';

  @override
  String get deleteEnglishVietnamese => 'Delete English–Vietnamese pack';

  @override
  String get wifiRecommendation =>
      'Wi-Fi is recommended. Your carrier may charge for mobile data.';

  @override
  String get downloadEnglishVietnamese => 'Download English–Vietnamese pack';

  @override
  String get cropSemantics =>
      'Drag on the image to select text. You can also use the text region buttons below.';

  @override
  String get imageOpenError => 'Cannot open the image.';

  @override
  String get imageUnsupported => 'Cannot open this image.';

  @override
  String get noRecognizedText =>
      'No text recognized yet. Select another region or change the script.';

  @override
  String get recognitionError =>
      'Recognition did not finish. Select the region again and retry.';

  @override
  String get regionTooLong =>
      'This region exceeds 5,000 characters. Select a smaller area.';

  @override
  String get photoTranslationError => 'Cannot translate yet. Try again.';

  @override
  String get close => 'Close';

  @override
  String get cropHint =>
      'Drag a box on the image to select text, or choose a recognized region.';

  @override
  String get processingImage => 'Processing image…';

  @override
  String get reselectRegion => 'Select region again';

  @override
  String get readSelectedRegion => 'Read selected region';

  @override
  String get editRecognizedText => 'Edit text before translating';

  @override
  String get translateSelectedText => 'Translate selected text';

  @override
  String get useTextInTranslate => 'Use text in Translate';

  @override
  String get nativeActionError => 'Cannot complete the action yet. Try again.';

  @override
  String get androidOnly => 'This action is currently supported on Android.';

  @override
  String get offlineResult => 'Offline translation';

  @override
  String get translation => 'Translation';

  @override
  String get replace => 'Replace';

  @override
  String get share => 'Share';

  @override
  String get listen => 'Listen';

  @override
  String get composeReply => 'Compose reply';

  @override
  String get email => 'Email';

  @override
  String get scriptLatin => 'Latin';

  @override
  String get scriptChinese => 'Chinese';

  @override
  String get interfaceLanguage => 'Interface language';

  @override
  String get systemLanguage => 'System default';

  @override
  String get nativeVietnamese => 'Tiếng Việt';

  @override
  String get nativeEnglish => 'English';

  @override
  String get urlExample => 'example.com/chapter';

  @override
  String get proUntil => 'Pro until';

  @override
  String get graceUntil => 'Grace period until';

  @override
  String onboardingStep(int step) {
    return 'Step $step / 3';
  }

  @override
  String translatedRegions(int count) {
    return 'Translated $count paragraphs / image regions';
  }

  @override
  String imageScript(String script) {
    return 'Image: $script';
  }

  @override
  String remainingUses(int count) {
    return '$count requests remaining';
  }

  @override
  String characterCount(int count, int limit) {
    return '$count of $limit characters';
  }

  @override
  String textRegion(int number) {
    return 'Text region $number';
  }

  @override
  String get invalidSharedImage => 'The source app did not send a valid image.';

  @override
  String get sharedImageTooLarge =>
      'Cannot open the image. Try an image smaller than 18 MB.';

  @override
  String get shareTranslation => 'Share translation';

  @override
  String get speechBusy => 'Preparing speech. Try again.';

  @override
  String get speechLanguage => 'No voice is installed for this language.';

  @override
  String get speechError =>
      'Cannot play speech. Check the text-to-speech service on your device.';

  @override
  String get readOnly => 'The source app does not allow replacing text.';

  @override
  String get translationAttribution => 'Powered by Google Translate';

  @override
  String get languagePortuguese => 'Portuguese';

  @override
  String get languageItalian => 'Italian';

  @override
  String get languageRussian => 'Russian';

  @override
  String get languageIndonesian => 'Indonesian';

  @override
  String get languageMalay => 'Malay';

  @override
  String get languageHindi => 'Hindi';

  @override
  String get languageArabic => 'Arabic';

  @override
  String get languageTurkish => 'Turkish';

  @override
  String get languageDutch => 'Dutch';

  @override
  String get languagePolish => 'Polish';

  @override
  String get languageUkrainian => 'Ukrainian';

  @override
  String get targetAuto => 'Target · Vietnamese / English';

  @override
  String get targetPrefix => 'Target · ';

  @override
  String get sourceText => 'Original text';

  @override
  String get editableSource => 'Editable original text';

  @override
  String get languagesUnavailable =>
      'Cannot load languages. Using the fallback list.';

  @override
  String get openingImage => 'Opening image…';

  @override
  String get sharedImageError => 'Cannot open the shared image.';

  @override
  String get shareHint => 'Share some text or an image.';

  @override
  String get recognizing => 'Recognizing text…';

  @override
  String get noTextInImage =>
      'No text recognized. You can enter the text manually.';

  @override
  String get serverNotConfigured => 'This build has no server configuration.';

  @override
  String get extensionNeedsNetwork =>
      'Cannot connect. This extension requires a network connection; open Swipelate to use a downloaded English–Vietnamese offline pack.';

  @override
  String get serviceRetry =>
      'The service is temporarily unavailable. Try again.';

  @override
  String get connectionRetry => 'Cannot connect. Try again.';

  @override
  String get googleResult => 'Translation · Google';

  @override
  String get photoPermission =>
      'Choose an image to recognize and translate text.';

  @override
  String get cameraPermission =>
      'Take a photo to recognize and translate text.';

  @override
  String get vocabTitle => 'Vocabulary';

  @override
  String get vocabSave => 'Save to vocabulary';

  @override
  String get vocabUnsave => 'Remove card';

  @override
  String get vocabFull => 'Your deck has reached the 5,000-card limit.';

  @override
  String get vocabLocalError => 'Could not read or save the local deck.';

  @override
  String get vocabSignIn => 'Sign in on the Polish tab to sync.';

  @override
  String get vocabDifferentAccount =>
      'This deck is linked to another Swipelate account.';

  @override
  String get vocabSyncMore =>
      'Sync progress was saved. Sync again to get the remaining cards.';

  @override
  String get vocabSyncError =>
      'Could not sync the deck. Your local cards are still available.';

  @override
  String get vocabSelectText =>
      'Select a word or short passage on the page first.';

  @override
  String get vocabReaderButton => 'Translate and save selected text';

  @override
  String get vocabClose => 'Close';

  @override
  String get vocabRemoved => 'Card removed';

  @override
  String get vocabUndo => 'Undo';

  @override
  String get vocabStudy => 'Review';

  @override
  String get vocabQuiz => 'Quiz';

  @override
  String get vocabQuizMinimum =>
      'Add at least four distinct answers to start a quiz.';

  @override
  String get vocabReverse => 'Reverse front and back';

  @override
  String get vocabSyncing => 'Syncing your deck…';

  @override
  String get vocabLocalOnly =>
      'This deck is stored on this device. Choose Sync to share it with your Swipelate account.';

  @override
  String get vocabSyncNow => 'Sync';

  @override
  String get vocabStopSync => 'Turn off sync';

  @override
  String get vocabSearch => 'Search cards';

  @override
  String get vocabEmpty => 'Save a translation to create your first card.';

  @override
  String get vocabNoMatch => 'No matching cards.';

  @override
  String get vocabAgain => 'Again';

  @override
  String get vocabHard => 'Hard';

  @override
  String get vocabGood => 'Good';

  @override
  String get vocabEasy => 'Easy';

  @override
  String get vocabFinished => 'Session complete';

  @override
  String get vocabShowFront => 'Tap to show front';

  @override
  String get vocabReveal => 'Tap to reveal answer';

  @override
  String get vocabOneMinute => '1 minute';

  @override
  String get vocabCorrect => 'Correct';

  @override
  String get vocabNext => 'Next';

  @override
  String vocabDueCount(int count) {
    return '$count due';
  }

  @override
  String vocabNewCount(int count) {
    return '$count new';
  }

  @override
  String vocabTotal(int count) {
    return '$count cards';
  }

  @override
  String vocabStreak(int count) {
    return '$count-day streak';
  }

  @override
  String vocabSynced(String date) {
    return 'Synced on $date';
  }

  @override
  String vocabScore(int score, int total) {
    return '$score/$total correct';
  }

  @override
  String vocabReviewed(int count) {
    return 'Reviewed $count cards';
  }

  @override
  String vocabProgress(int current, int total) {
    return '$current/$total';
  }

  @override
  String vocabNextDays(num days) {
    return '$days days';
  }

  @override
  String vocabAnswer(String answer) {
    return 'Correct answer: $answer';
  }

  @override
  String get accountTargetChoose =>
      'Select a target language in Translate before saving.';

  @override
  String get accountTargetEmpty =>
      'The account has no saved target language supported on this device.';

  @override
  String get accountTargetSaved => 'Target language saved to your account.';

  @override
  String get accountTargetApplied => 'Account target language applied.';

  @override
  String get accountTargetUpload => 'Save target language';

  @override
  String get accountTargetDownload => 'Apply language from account';
}
