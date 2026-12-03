import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:intl/intl.dart' as intl;

import 'app_localizations_en.dart';
import 'app_localizations_vi.dart';

// ignore_for_file: type=lint

/// Callers can lookup localized strings with an instance of AppLocalizations
/// returned by `AppLocalizations.of(context)`.
///
/// Applications need to include `AppLocalizations.delegate()` in their app's
/// `localizationDelegates` list, and the locales they support in the app's
/// `supportedLocales` list. For example:
///
/// ```dart
/// import 'l10n/app_localizations.dart';
///
/// return MaterialApp(
///   localizationsDelegates: AppLocalizations.localizationsDelegates,
///   supportedLocales: AppLocalizations.supportedLocales,
///   home: MyApplicationHome(),
/// );
/// ```
///
/// ## Update pubspec.yaml
///
/// Please make sure to update your pubspec.yaml to include the following
/// packages:
///
/// ```yaml
/// dependencies:
///   # Internationalization support.
///   flutter_localizations:
///     sdk: flutter
///   intl: any # Use the pinned version from flutter_localizations
///
///   # Rest of dependencies
/// ```
///
/// ## iOS Applications
///
/// iOS applications define key application metadata, including supported
/// locales, in an Info.plist file that is built into the application bundle.
/// To configure the locales supported by your app, you’ll need to edit this
/// file.
///
/// First, open your project’s ios/Runner.xcworkspace Xcode workspace file.
/// Then, in the Project Navigator, open the Info.plist file under the Runner
/// project’s Runner folder.
///
/// Next, select the Information Property List item, select Add Item from the
/// Editor menu, then select Localizations from the pop-up menu.
///
/// Select and expand the newly-created Localizations item then, for each
/// locale your application supports, add a new item and select the locale
/// you wish to add from the pop-up menu in the Value field. This list should
/// be consistent with the languages listed in the AppLocalizations.supportedLocales
/// property.
abstract class AppLocalizations {
  AppLocalizations(String locale)
    : localeName = intl.Intl.canonicalizedLocale(locale.toString());

  final String localeName;

  static AppLocalizations of(BuildContext context) {
    return Localizations.of<AppLocalizations>(context, AppLocalizations)!;
  }

  static const LocalizationsDelegate<AppLocalizations> delegate =
      _AppLocalizationsDelegate();

  /// A list of this localizations delegate along with the default localizations
  /// delegates.
  ///
  /// Returns a list of localizations delegates containing this delegate along with
  /// GlobalMaterialLocalizations.delegate, GlobalCupertinoLocalizations.delegate,
  /// and GlobalWidgetsLocalizations.delegate.
  ///
  /// Additional delegates can be added by appending to this list in
  /// MaterialApp. This list does not have to be used at all if a custom list
  /// of delegates is preferred or required.
  static const List<LocalizationsDelegate<dynamic>> localizationsDelegates =
      <LocalizationsDelegate<dynamic>>[
        delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ];

  /// A list of this localizations delegate's supported locales.
  static const List<Locale> supportedLocales = <Locale>[
    Locale('en'),
    Locale('vi'),
  ];

  /// No description provided for @serviceDisabled.
  ///
  /// In en, this message translates to:
  /// **'Mobile service is not enabled on the server yet. Try again later.'**
  String get serviceDisabled;

  /// No description provided for @quotaExceeded.
  ///
  /// In en, this message translates to:
  /// **'The online limit has been reached or too many requests were sent. Try again later. To translate English–Vietnamese, use the offline pack or download it in Settings.'**
  String get quotaExceeded;

  /// No description provided for @serverUnavailable.
  ///
  /// In en, this message translates to:
  /// **'The server is temporarily unavailable. Try again later.'**
  String get serverUnavailable;

  /// No description provided for @serviceUnavailable.
  ///
  /// In en, this message translates to:
  /// **'The service is temporarily unavailable.'**
  String get serviceUnavailable;

  /// No description provided for @networkError.
  ///
  /// In en, this message translates to:
  /// **'Cannot connect to the service. Check your internet connection and try again.'**
  String get networkError;

  /// No description provided for @polishCheckError.
  ///
  /// In en, this message translates to:
  /// **'Cannot check the writing service. Try again.'**
  String get polishCheckError;

  /// No description provided for @invalidResponse.
  ///
  /// In en, this message translates to:
  /// **'The service returned an invalid result.'**
  String get invalidResponse;

  /// No description provided for @incompleteResponse.
  ///
  /// In en, this message translates to:
  /// **'The service returned an incomplete result.'**
  String get incompleteResponse;

  /// No description provided for @missingOfflinePack.
  ///
  /// In en, this message translates to:
  /// **'Online translation is unavailable. Open Settings and download the English–Vietnamese pack when connected to translate offline.'**
  String get missingOfflinePack;

  /// No description provided for @unsupportedOffline.
  ///
  /// In en, this message translates to:
  /// **'The offline pack supports English to Vietnamese and Vietnamese to English.'**
  String get unsupportedOffline;

  /// No description provided for @packDownloadError.
  ///
  /// In en, this message translates to:
  /// **'The language pack download did not finish. Try again.'**
  String get packDownloadError;

  /// No description provided for @packDeleteError.
  ///
  /// In en, this message translates to:
  /// **'Cannot delete the English–Vietnamese pack. Try again.'**
  String get packDeleteError;

  /// No description provided for @scriptJapanese.
  ///
  /// In en, this message translates to:
  /// **'Japanese'**
  String get scriptJapanese;

  /// No description provided for @scriptKorean.
  ///
  /// In en, this message translates to:
  /// **'Korean'**
  String get scriptKorean;

  /// No description provided for @languageVietnamese.
  ///
  /// In en, this message translates to:
  /// **'Vietnamese'**
  String get languageVietnamese;

  /// No description provided for @languageEnglish.
  ///
  /// In en, this message translates to:
  /// **'English'**
  String get languageEnglish;

  /// No description provided for @languageJapanese.
  ///
  /// In en, this message translates to:
  /// **'Japanese'**
  String get languageJapanese;

  /// No description provided for @languageChineseSimplified.
  ///
  /// In en, this message translates to:
  /// **'Chinese (Simplified)'**
  String get languageChineseSimplified;

  /// No description provided for @languageChineseTraditional.
  ///
  /// In en, this message translates to:
  /// **'Chinese (Traditional)'**
  String get languageChineseTraditional;

  /// No description provided for @languageKorean.
  ///
  /// In en, this message translates to:
  /// **'Korean'**
  String get languageKorean;

  /// No description provided for @languageFrench.
  ///
  /// In en, this message translates to:
  /// **'French'**
  String get languageFrench;

  /// No description provided for @languageGerman.
  ///
  /// In en, this message translates to:
  /// **'German'**
  String get languageGerman;

  /// No description provided for @languageThai.
  ///
  /// In en, this message translates to:
  /// **'Thai'**
  String get languageThai;

  /// No description provided for @languageSpanish.
  ///
  /// In en, this message translates to:
  /// **'Spanish'**
  String get languageSpanish;

  /// No description provided for @settings.
  ///
  /// In en, this message translates to:
  /// **'Settings'**
  String get settings;

  /// No description provided for @translate.
  ///
  /// In en, this message translates to:
  /// **'Translate'**
  String get translate;

  /// No description provided for @reader.
  ///
  /// In en, this message translates to:
  /// **'Read web'**
  String get reader;

  /// No description provided for @polish.
  ///
  /// In en, this message translates to:
  /// **'Polish'**
  String get polish;

  /// No description provided for @savePreferenceError.
  ///
  /// In en, this message translates to:
  /// **'Cannot save your choice. Try again.'**
  String get savePreferenceError;

  /// No description provided for @onboardingTitle.
  ///
  /// In en, this message translates to:
  /// **'Understand anywhere'**
  String get onboardingTitle;

  /// No description provided for @onboardingDescription.
  ///
  /// In en, this message translates to:
  /// **'Translate text, read web pages and recognize text in images with Swipelate.'**
  String get onboardingDescription;

  /// No description provided for @onboardingSelectTitle.
  ///
  /// In en, this message translates to:
  /// **'Select text to translate'**
  String get onboardingSelectTitle;

  /// No description provided for @onboardingSelectDescription.
  ///
  /// In en, this message translates to:
  /// **'In another app, select text and choose Swipelate from the menu. You can also share text or images to Swipelate.'**
  String get onboardingSelectDescription;

  /// No description provided for @onboardingOfflineTitle.
  ///
  /// In en, this message translates to:
  /// **'Ready without a connection'**
  String get onboardingOfflineTitle;

  /// No description provided for @onboardingOfflineDescription.
  ///
  /// In en, this message translates to:
  /// **'Open Settings to download the English–Vietnamese pack, about 30 MB, when connected. The app uses it automatically when online translation is unavailable.'**
  String get onboardingOfflineDescription;

  /// No description provided for @skip.
  ///
  /// In en, this message translates to:
  /// **'Skip'**
  String get skip;

  /// No description provided for @getStarted.
  ///
  /// In en, this message translates to:
  /// **'Get started'**
  String get getStarted;

  /// No description provided for @continueAction.
  ///
  /// In en, this message translates to:
  /// **'Continue'**
  String get continueAction;

  /// No description provided for @noSharedText.
  ///
  /// In en, this message translates to:
  /// **'No text received yet.'**
  String get noSharedText;

  /// No description provided for @noSelectedImageText.
  ///
  /// In en, this message translates to:
  /// **'No image text selected yet.'**
  String get noSelectedImageText;

  /// No description provided for @operationError.
  ///
  /// In en, this message translates to:
  /// **'The action did not finish. Try again.'**
  String get operationError;

  /// No description provided for @closeReturnSemantics.
  ///
  /// In en, this message translates to:
  /// **'Close and return to the previous app'**
  String get closeReturnSemantics;

  /// No description provided for @translateWithSwipelate.
  ///
  /// In en, this message translates to:
  /// **'Translate with Swipelate'**
  String get translateWithSwipelate;

  /// No description provided for @closeReturn.
  ///
  /// In en, this message translates to:
  /// **'Close and return'**
  String get closeReturn;

  /// No description provided for @translating.
  ///
  /// In en, this message translates to:
  /// **'Translating…'**
  String get translating;

  /// No description provided for @openInApp.
  ///
  /// In en, this message translates to:
  /// **'Open in app'**
  String get openInApp;

  /// No description provided for @pageOpenError.
  ///
  /// In en, this message translates to:
  /// **'Cannot open the page. Check the address and your connection.'**
  String get pageOpenError;

  /// No description provided for @invalidUrl.
  ///
  /// In en, this message translates to:
  /// **'Enter a valid HTTPS address, such as example.com/chapter'**
  String get invalidUrl;

  /// No description provided for @translationModeError.
  ///
  /// In en, this message translates to:
  /// **'Cannot change translation mode. Try again.'**
  String get translationModeError;

  /// No description provided for @viewModeError.
  ///
  /// In en, this message translates to:
  /// **'Cannot change the view. Try again.'**
  String get viewModeError;

  /// No description provided for @paragraphTooLong.
  ///
  /// In en, this message translates to:
  /// **'This paragraph is too long. Select and share part of the text.'**
  String get paragraphTooLong;

  /// No description provided for @pageReadError.
  ///
  /// In en, this message translates to:
  /// **'Cannot read the page content. Try again.'**
  String get pageReadError;

  /// No description provided for @imageDownloadError.
  ///
  /// In en, this message translates to:
  /// **'Cannot download the image. Try again.'**
  String get imageDownloadError;

  /// No description provided for @imageDecodeError.
  ///
  /// In en, this message translates to:
  /// **'Cannot decode the image. Try again.'**
  String get imageDecodeError;

  /// No description provided for @webAddress.
  ///
  /// In en, this message translates to:
  /// **'Web address'**
  String get webAddress;

  /// No description provided for @openLink.
  ///
  /// In en, this message translates to:
  /// **'Open link'**
  String get openLink;

  /// No description provided for @loadingPageLabel.
  ///
  /// In en, this message translates to:
  /// **'Loading page'**
  String get loadingPageLabel;

  /// No description provided for @translateOnScroll.
  ///
  /// In en, this message translates to:
  /// **'Translate on scroll'**
  String get translateOnScroll;

  /// No description provided for @loadingPage.
  ///
  /// In en, this message translates to:
  /// **'Loading page…'**
  String get loadingPage;

  /// No description provided for @unsupportedPage.
  ///
  /// In en, this message translates to:
  /// **'This page does not support translation on scroll yet'**
  String get unsupportedPage;

  /// No description provided for @scrollTranslationOn.
  ///
  /// In en, this message translates to:
  /// **'On · translates content as you scroll'**
  String get scrollTranslationOn;

  /// No description provided for @scrollTranslationOff.
  ///
  /// In en, this message translates to:
  /// **'Off · original text only'**
  String get scrollTranslationOff;

  /// No description provided for @translatingContentLabel.
  ///
  /// In en, this message translates to:
  /// **'Translating content'**
  String get translatingContentLabel;

  /// No description provided for @translatingContent.
  ///
  /// In en, this message translates to:
  /// **'Translating content…'**
  String get translatingContent;

  /// No description provided for @bilingual.
  ///
  /// In en, this message translates to:
  /// **'Bilingual'**
  String get bilingual;

  /// No description provided for @original.
  ///
  /// In en, this message translates to:
  /// **'Original'**
  String get original;

  /// No description provided for @imageText.
  ///
  /// In en, this message translates to:
  /// **'Text in image'**
  String get imageText;

  /// No description provided for @retryImages.
  ///
  /// In en, this message translates to:
  /// **'Retry untranslated images'**
  String get retryImages;

  /// No description provided for @retry.
  ///
  /// In en, this message translates to:
  /// **'Try again'**
  String get retry;

  /// No description provided for @untestedPage.
  ///
  /// In en, this message translates to:
  /// **'This page has not been tested. Share text or use a screenshot to translate.'**
  String get untestedPage;

  /// No description provided for @readerTitle.
  ///
  /// In en, this message translates to:
  /// **'Keep reading in\nVietnamese.'**
  String get readerTitle;

  /// No description provided for @readerDescription.
  ///
  /// In en, this message translates to:
  /// **'Translation on scroll supports the sample chapter and tested pages. On other pages, select text or share a screenshot to translate.'**
  String get readerDescription;

  /// No description provided for @openSample.
  ///
  /// In en, this message translates to:
  /// **'Open sample chapter'**
  String get openSample;

  /// No description provided for @pasteTooLong.
  ///
  /// In en, this message translates to:
  /// **'The text exceeds 5,000 characters. Split it before pasting.'**
  String get pasteTooLong;

  /// No description provided for @clipboardEmpty.
  ///
  /// In en, this message translates to:
  /// **'The clipboard has no text.'**
  String get clipboardEmpty;

  /// No description provided for @clipboardReadError.
  ///
  /// In en, this message translates to:
  /// **'Cannot read the clipboard.'**
  String get clipboardReadError;

  /// No description provided for @cameraDenied.
  ///
  /// In en, this message translates to:
  /// **'Camera permission is not granted. Open system Settings > Swipelate > Permissions to allow the camera, or choose an image from your gallery.'**
  String get cameraDenied;

  /// No description provided for @imagePickError.
  ///
  /// In en, this message translates to:
  /// **'Cannot open the image. Choose it again.'**
  String get imagePickError;

  /// No description provided for @quickTranslate.
  ///
  /// In en, this message translates to:
  /// **'Quick translation'**
  String get quickTranslate;

  /// No description provided for @translateDescription.
  ///
  /// In en, this message translates to:
  /// **'Type or paste text. The translation appears when you stop typing.'**
  String get translateDescription;

  /// No description provided for @paste.
  ///
  /// In en, this message translates to:
  /// **'Paste'**
  String get paste;

  /// No description provided for @chooseImage.
  ///
  /// In en, this message translates to:
  /// **'Choose image'**
  String get chooseImage;

  /// No description provided for @takePhoto.
  ///
  /// In en, this message translates to:
  /// **'Take photo'**
  String get takePhoto;

  /// No description provided for @clearText.
  ///
  /// In en, this message translates to:
  /// **'Clear text'**
  String get clearText;

  /// No description provided for @translateWithGoogle.
  ///
  /// In en, this message translates to:
  /// **'Translate with Google'**
  String get translateWithGoogle;

  /// No description provided for @selectionHint.
  ///
  /// In en, this message translates to:
  /// **'You can also select text in another app and choose Swipelate to translate instantly.'**
  String get selectionHint;

  /// No description provided for @recent.
  ///
  /// In en, this message translates to:
  /// **'Recent'**
  String get recent;

  /// No description provided for @clearHistory.
  ///
  /// In en, this message translates to:
  /// **'Clear translation history'**
  String get clearHistory;

  /// No description provided for @historyLocalOnly.
  ///
  /// In en, this message translates to:
  /// **'Stored only on this device.'**
  String get historyLocalOnly;

  /// No description provided for @toneFix.
  ///
  /// In en, this message translates to:
  /// **'Fix errors'**
  String get toneFix;

  /// No description provided for @tonePolite.
  ///
  /// In en, this message translates to:
  /// **'Polite'**
  String get tonePolite;

  /// No description provided for @toneProfessional.
  ///
  /// In en, this message translates to:
  /// **'Professional'**
  String get toneProfessional;

  /// No description provided for @toneConcise.
  ///
  /// In en, this message translates to:
  /// **'Concise'**
  String get toneConcise;

  /// No description provided for @toneFriendly.
  ///
  /// In en, this message translates to:
  /// **'Friendly'**
  String get toneFriendly;

  /// No description provided for @noUsesLeft.
  ///
  /// In en, this message translates to:
  /// **'You have used all available requests.'**
  String get noUsesLeft;

  /// No description provided for @polishTooLong.
  ///
  /// In en, this message translates to:
  /// **'Polish supports up to 1,000 characters per request.'**
  String get polishTooLong;

  /// No description provided for @comparisonTooLong.
  ///
  /// In en, this message translates to:
  /// **'The text is too long to compare.'**
  String get comparisonTooLong;

  /// No description provided for @polishDescription.
  ///
  /// In en, this message translates to:
  /// **'Improve your wording and check its meaning before replying.'**
  String get polishDescription;

  /// No description provided for @polishDisabled.
  ///
  /// In en, this message translates to:
  /// **'AI writing tones are temporarily unavailable. Grammar fixes are still available.'**
  String get polishDisabled;

  /// No description provided for @grammarProvider.
  ///
  /// In en, this message translates to:
  /// **'Grammar fixes may send the draft to'**
  String get grammarProvider;

  /// No description provided for @grammarUnavailable.
  ///
  /// In en, this message translates to:
  /// **'LanguageTool is unavailable. Try again later.'**
  String get grammarUnavailable;

  /// No description provided for @grammarLanguageUnavailable.
  ///
  /// In en, this message translates to:
  /// **'LanguageTool does not support grammar fixes for this language.'**
  String get grammarLanguageUnavailable;

  /// No description provided for @checkingPolish.
  ///
  /// In en, this message translates to:
  /// **'Checking the writing service…'**
  String get checkingPolish;

  /// No description provided for @polishNotChecked.
  ///
  /// In en, this message translates to:
  /// **'The writing service could not be checked.'**
  String get polishNotChecked;

  /// No description provided for @loadAccount.
  ///
  /// In en, this message translates to:
  /// **'Load account details'**
  String get loadAccount;

  /// No description provided for @trialUsedUp.
  ///
  /// In en, this message translates to:
  /// **'Trial used up. See how to upgrade to Pro'**
  String get trialUsedUp;

  /// No description provided for @signInDescription.
  ///
  /// In en, this message translates to:
  /// **'Sign in with your Swipelate email.'**
  String get signInDescription;

  /// No description provided for @sixDigitCode.
  ///
  /// In en, this message translates to:
  /// **'6-digit code'**
  String get sixDigitCode;

  /// No description provided for @sendSignInCode.
  ///
  /// In en, this message translates to:
  /// **'Send sign-in code'**
  String get sendSignInCode;

  /// No description provided for @signIn.
  ///
  /// In en, this message translates to:
  /// **'Sign in'**
  String get signIn;

  /// No description provided for @changeEmail.
  ///
  /// In en, this message translates to:
  /// **'Change email'**
  String get changeEmail;

  /// No description provided for @resendCode.
  ///
  /// In en, this message translates to:
  /// **'Resend code'**
  String get resendCode;

  /// No description provided for @refreshAccount.
  ///
  /// In en, this message translates to:
  /// **'Refresh account'**
  String get refreshAccount;

  /// No description provided for @signOut.
  ///
  /// In en, this message translates to:
  /// **'Sign out'**
  String get signOut;

  /// No description provided for @upgradePro.
  ///
  /// In en, this message translates to:
  /// **'Upgrade to Swipelate Pro'**
  String get upgradePro;

  /// No description provided for @promoCode.
  ///
  /// In en, this message translates to:
  /// **'Promo code'**
  String get promoCode;

  /// No description provided for @applyCode.
  ///
  /// In en, this message translates to:
  /// **'Apply code'**
  String get applyCode;

  /// No description provided for @vietnameseDraft.
  ///
  /// In en, this message translates to:
  /// **'Vietnamese draft'**
  String get vietnameseDraft;

  /// No description provided for @foreignSentence.
  ///
  /// In en, this message translates to:
  /// **'Foreign-language text'**
  String get foreignSentence;

  /// No description provided for @draft.
  ///
  /// In en, this message translates to:
  /// **'Draft'**
  String get draft;

  /// No description provided for @draftHint.
  ///
  /// In en, this message translates to:
  /// **'Write your idea in Vietnamese or paste text to improve.'**
  String get draftHint;

  /// No description provided for @tone.
  ///
  /// In en, this message translates to:
  /// **'Tone'**
  String get tone;

  /// No description provided for @polishSentence.
  ///
  /// In en, this message translates to:
  /// **'Polish text'**
  String get polishSentence;

  /// No description provided for @beforePolish.
  ///
  /// In en, this message translates to:
  /// **'Before polishing'**
  String get beforePolish;

  /// No description provided for @afterPolish.
  ///
  /// In en, this message translates to:
  /// **'After polishing'**
  String get afterPolish;

  /// No description provided for @reply.
  ///
  /// In en, this message translates to:
  /// **'Reply'**
  String get reply;

  /// No description provided for @alternativeWording.
  ///
  /// In en, this message translates to:
  /// **'Try another version'**
  String get alternativeWording;

  /// No description provided for @vietnameseMeaning.
  ///
  /// In en, this message translates to:
  /// **'Vietnamese meaning'**
  String get vietnameseMeaning;

  /// No description provided for @comparing.
  ///
  /// In en, this message translates to:
  /// **'Comparing…'**
  String get comparing;

  /// No description provided for @compareVietnamese.
  ///
  /// In en, this message translates to:
  /// **'Check Vietnamese meaning'**
  String get compareVietnamese;

  /// No description provided for @applyToDraft.
  ///
  /// In en, this message translates to:
  /// **'Apply to draft'**
  String get applyToDraft;

  /// No description provided for @appliedToDraft.
  ///
  /// In en, this message translates to:
  /// **'Applied to draft.'**
  String get appliedToDraft;

  /// No description provided for @copy.
  ///
  /// In en, this message translates to:
  /// **'Copy'**
  String get copy;

  /// No description provided for @translationTooLong.
  ///
  /// In en, this message translates to:
  /// **'Translate up to 5,000 characters at a time.'**
  String get translationTooLong;

  /// No description provided for @translationError.
  ///
  /// In en, this message translates to:
  /// **'Cannot translate the text yet. Try again.'**
  String get translationError;

  /// No description provided for @textToTranslate.
  ///
  /// In en, this message translates to:
  /// **'Text to translate'**
  String get textToTranslate;

  /// No description provided for @textInputHint.
  ///
  /// In en, this message translates to:
  /// **'Type or paste text'**
  String get textInputHint;

  /// No description provided for @copied.
  ///
  /// In en, this message translates to:
  /// **'Copied'**
  String get copied;

  /// No description provided for @copyError.
  ///
  /// In en, this message translates to:
  /// **'Cannot copy yet. Try again.'**
  String get copyError;

  /// No description provided for @language.
  ///
  /// In en, this message translates to:
  /// **'Language'**
  String get language;

  /// No description provided for @searchLanguages.
  ///
  /// In en, this message translates to:
  /// **'Search languages'**
  String get searchLanguages;

  /// No description provided for @noLanguages.
  ///
  /// In en, this message translates to:
  /// **'No languages found.'**
  String get noLanguages;

  /// No description provided for @recentlyUsed.
  ///
  /// In en, this message translates to:
  /// **'Recently used'**
  String get recentlyUsed;

  /// No description provided for @autoDetect.
  ///
  /// In en, this message translates to:
  /// **'Auto-detect'**
  String get autoDetect;

  /// No description provided for @sourceLanguage.
  ///
  /// In en, this message translates to:
  /// **'Source language'**
  String get sourceLanguage;

  /// No description provided for @vietnameseEnglish.
  ///
  /// In en, this message translates to:
  /// **'Vietnamese / English'**
  String get vietnameseEnglish;

  /// No description provided for @targetLanguage.
  ///
  /// In en, this message translates to:
  /// **'Target language'**
  String get targetLanguage;

  /// No description provided for @swapNeedsDetection.
  ///
  /// In en, this message translates to:
  /// **'Translate to detect the language before swapping'**
  String get swapNeedsDetection;

  /// No description provided for @swapLanguages.
  ///
  /// In en, this message translates to:
  /// **'Swap languages'**
  String get swapLanguages;

  /// No description provided for @offlineNotice.
  ///
  /// In en, this message translates to:
  /// **'Online translation is unavailable. This translation uses the offline pack on your device.'**
  String get offlineNotice;

  /// No description provided for @packCheckError.
  ///
  /// In en, this message translates to:
  /// **'Cannot check the language pack. Try again.'**
  String get packCheckError;

  /// No description provided for @packDownloadRecovery.
  ///
  /// In en, this message translates to:
  /// **'Cannot download the pack. Check your connection and free storage, then try again.'**
  String get packDownloadRecovery;

  /// No description provided for @packDeleteRecovery.
  ///
  /// In en, this message translates to:
  /// **'Cannot delete the pack. Try again.'**
  String get packDeleteRecovery;

  /// No description provided for @deletePackTitle.
  ///
  /// In en, this message translates to:
  /// **'Delete the English–Vietnamese pack?'**
  String get deletePackTitle;

  /// No description provided for @deletePackDescription.
  ///
  /// In en, this message translates to:
  /// **'You will need to download it again when connected to translate offline. Online translation will still work.'**
  String get deletePackDescription;

  /// No description provided for @keepPack.
  ///
  /// In en, this message translates to:
  /// **'Keep pack'**
  String get keepPack;

  /// No description provided for @deletePack.
  ///
  /// In en, this message translates to:
  /// **'Delete pack'**
  String get deletePack;

  /// No description provided for @offlineTranslation.
  ///
  /// In en, this message translates to:
  /// **'Offline translation'**
  String get offlineTranslation;

  /// No description provided for @offlineDescription.
  ///
  /// In en, this message translates to:
  /// **'The app tries online translation first. If the service cannot be reached, it uses the downloaded pack and labels the result.'**
  String get offlineDescription;

  /// No description provided for @englishVietnamese.
  ///
  /// In en, this message translates to:
  /// **'English–Vietnamese'**
  String get englishVietnamese;

  /// No description provided for @packSize.
  ///
  /// In en, this message translates to:
  /// **'About 30 MB · Both directions'**
  String get packSize;

  /// No description provided for @englishBundled.
  ///
  /// In en, this message translates to:
  /// **'English is built in; only the Vietnamese pack needs downloading.'**
  String get englishBundled;

  /// No description provided for @packTechnology.
  ///
  /// In en, this message translates to:
  /// **'Powered by Google. Actual size may vary.'**
  String get packTechnology;

  /// No description provided for @checkingPack.
  ///
  /// In en, this message translates to:
  /// **'Checking language pack…'**
  String get checkingPack;

  /// No description provided for @downloadingPack.
  ///
  /// In en, this message translates to:
  /// **'Downloading English–Vietnamese pack…'**
  String get downloadingPack;

  /// No description provided for @deletingPack.
  ///
  /// In en, this message translates to:
  /// **'Deleting English–Vietnamese pack…'**
  String get deletingPack;

  /// No description provided for @packReady.
  ///
  /// In en, this message translates to:
  /// **'Downloaded · Ready offline'**
  String get packReady;

  /// No description provided for @packMissing.
  ///
  /// In en, this message translates to:
  /// **'Not downloaded'**
  String get packMissing;

  /// No description provided for @deleteEnglishVietnamese.
  ///
  /// In en, this message translates to:
  /// **'Delete English–Vietnamese pack'**
  String get deleteEnglishVietnamese;

  /// No description provided for @wifiRecommendation.
  ///
  /// In en, this message translates to:
  /// **'Wi-Fi is recommended. Your carrier may charge for mobile data.'**
  String get wifiRecommendation;

  /// No description provided for @downloadEnglishVietnamese.
  ///
  /// In en, this message translates to:
  /// **'Download English–Vietnamese pack'**
  String get downloadEnglishVietnamese;

  /// No description provided for @cropSemantics.
  ///
  /// In en, this message translates to:
  /// **'Drag on the image to select text. You can also use the text region buttons below.'**
  String get cropSemantics;

  /// No description provided for @imageOpenError.
  ///
  /// In en, this message translates to:
  /// **'Cannot open the image.'**
  String get imageOpenError;

  /// No description provided for @imageUnsupported.
  ///
  /// In en, this message translates to:
  /// **'Cannot open this image.'**
  String get imageUnsupported;

  /// No description provided for @noRecognizedText.
  ///
  /// In en, this message translates to:
  /// **'No text recognized yet. Select another region or change the script.'**
  String get noRecognizedText;

  /// No description provided for @recognitionError.
  ///
  /// In en, this message translates to:
  /// **'Recognition did not finish. Select the region again and retry.'**
  String get recognitionError;

  /// No description provided for @regionTooLong.
  ///
  /// In en, this message translates to:
  /// **'This region exceeds 5,000 characters. Select a smaller area.'**
  String get regionTooLong;

  /// No description provided for @photoTranslationError.
  ///
  /// In en, this message translates to:
  /// **'Cannot translate yet. Try again.'**
  String get photoTranslationError;

  /// No description provided for @close.
  ///
  /// In en, this message translates to:
  /// **'Close'**
  String get close;

  /// No description provided for @cropHint.
  ///
  /// In en, this message translates to:
  /// **'Drag a box on the image to select text, or choose a recognized region.'**
  String get cropHint;

  /// No description provided for @processingImage.
  ///
  /// In en, this message translates to:
  /// **'Processing image…'**
  String get processingImage;

  /// No description provided for @reselectRegion.
  ///
  /// In en, this message translates to:
  /// **'Select region again'**
  String get reselectRegion;

  /// No description provided for @readSelectedRegion.
  ///
  /// In en, this message translates to:
  /// **'Read selected region'**
  String get readSelectedRegion;

  /// No description provided for @editRecognizedText.
  ///
  /// In en, this message translates to:
  /// **'Edit text before translating'**
  String get editRecognizedText;

  /// No description provided for @translateSelectedText.
  ///
  /// In en, this message translates to:
  /// **'Translate selected text'**
  String get translateSelectedText;

  /// No description provided for @useTextInTranslate.
  ///
  /// In en, this message translates to:
  /// **'Use text in Translate'**
  String get useTextInTranslate;

  /// No description provided for @nativeActionError.
  ///
  /// In en, this message translates to:
  /// **'Cannot complete the action yet. Try again.'**
  String get nativeActionError;

  /// No description provided for @androidOnly.
  ///
  /// In en, this message translates to:
  /// **'This action is currently supported on Android.'**
  String get androidOnly;

  /// No description provided for @offlineResult.
  ///
  /// In en, this message translates to:
  /// **'Offline translation'**
  String get offlineResult;

  /// No description provided for @translation.
  ///
  /// In en, this message translates to:
  /// **'Translation'**
  String get translation;

  /// No description provided for @replace.
  ///
  /// In en, this message translates to:
  /// **'Replace'**
  String get replace;

  /// No description provided for @share.
  ///
  /// In en, this message translates to:
  /// **'Share'**
  String get share;

  /// No description provided for @listen.
  ///
  /// In en, this message translates to:
  /// **'Listen'**
  String get listen;

  /// No description provided for @composeReply.
  ///
  /// In en, this message translates to:
  /// **'Compose reply'**
  String get composeReply;

  /// No description provided for @email.
  ///
  /// In en, this message translates to:
  /// **'Email'**
  String get email;

  /// No description provided for @scriptLatin.
  ///
  /// In en, this message translates to:
  /// **'Latin'**
  String get scriptLatin;

  /// No description provided for @scriptChinese.
  ///
  /// In en, this message translates to:
  /// **'Chinese'**
  String get scriptChinese;

  /// No description provided for @interfaceLanguage.
  ///
  /// In en, this message translates to:
  /// **'Interface language'**
  String get interfaceLanguage;

  /// No description provided for @systemLanguage.
  ///
  /// In en, this message translates to:
  /// **'System default'**
  String get systemLanguage;

  /// No description provided for @nativeVietnamese.
  ///
  /// In en, this message translates to:
  /// **'Tiếng Việt'**
  String get nativeVietnamese;

  /// No description provided for @nativeEnglish.
  ///
  /// In en, this message translates to:
  /// **'English'**
  String get nativeEnglish;

  /// No description provided for @urlExample.
  ///
  /// In en, this message translates to:
  /// **'example.com/chapter'**
  String get urlExample;

  /// No description provided for @proUntil.
  ///
  /// In en, this message translates to:
  /// **'Pro until'**
  String get proUntil;

  /// No description provided for @graceUntil.
  ///
  /// In en, this message translates to:
  /// **'Grace period until'**
  String get graceUntil;

  /// No description provided for @onboardingStep.
  ///
  /// In en, this message translates to:
  /// **'Step {step} / 3'**
  String onboardingStep(int step);

  /// No description provided for @translatedRegions.
  ///
  /// In en, this message translates to:
  /// **'Translated {count} paragraphs / image regions'**
  String translatedRegions(int count);

  /// No description provided for @imageScript.
  ///
  /// In en, this message translates to:
  /// **'Image: {script}'**
  String imageScript(String script);

  /// No description provided for @remainingUses.
  ///
  /// In en, this message translates to:
  /// **'{count} requests remaining'**
  String remainingUses(int count);

  /// No description provided for @characterCount.
  ///
  /// In en, this message translates to:
  /// **'{count} of {limit} characters'**
  String characterCount(int count, int limit);

  /// No description provided for @textRegion.
  ///
  /// In en, this message translates to:
  /// **'Text region {number}'**
  String textRegion(int number);

  /// No description provided for @invalidSharedImage.
  ///
  /// In en, this message translates to:
  /// **'The source app did not send a valid image.'**
  String get invalidSharedImage;

  /// No description provided for @sharedImageTooLarge.
  ///
  /// In en, this message translates to:
  /// **'Cannot open the image. Try an image smaller than 18 MB.'**
  String get sharedImageTooLarge;

  /// No description provided for @shareTranslation.
  ///
  /// In en, this message translates to:
  /// **'Share translation'**
  String get shareTranslation;

  /// No description provided for @speechBusy.
  ///
  /// In en, this message translates to:
  /// **'Preparing speech. Try again.'**
  String get speechBusy;

  /// No description provided for @speechLanguage.
  ///
  /// In en, this message translates to:
  /// **'No voice is installed for this language.'**
  String get speechLanguage;

  /// No description provided for @speechError.
  ///
  /// In en, this message translates to:
  /// **'Cannot play speech. Check the text-to-speech service on your device.'**
  String get speechError;

  /// No description provided for @readOnly.
  ///
  /// In en, this message translates to:
  /// **'The source app does not allow replacing text.'**
  String get readOnly;

  /// No description provided for @translationAttribution.
  ///
  /// In en, this message translates to:
  /// **'Powered by Google Translate'**
  String get translationAttribution;

  /// No description provided for @languagePortuguese.
  ///
  /// In en, this message translates to:
  /// **'Portuguese'**
  String get languagePortuguese;

  /// No description provided for @languageItalian.
  ///
  /// In en, this message translates to:
  /// **'Italian'**
  String get languageItalian;

  /// No description provided for @languageRussian.
  ///
  /// In en, this message translates to:
  /// **'Russian'**
  String get languageRussian;

  /// No description provided for @languageIndonesian.
  ///
  /// In en, this message translates to:
  /// **'Indonesian'**
  String get languageIndonesian;

  /// No description provided for @languageMalay.
  ///
  /// In en, this message translates to:
  /// **'Malay'**
  String get languageMalay;

  /// No description provided for @languageHindi.
  ///
  /// In en, this message translates to:
  /// **'Hindi'**
  String get languageHindi;

  /// No description provided for @languageArabic.
  ///
  /// In en, this message translates to:
  /// **'Arabic'**
  String get languageArabic;

  /// No description provided for @languageTurkish.
  ///
  /// In en, this message translates to:
  /// **'Turkish'**
  String get languageTurkish;

  /// No description provided for @languageDutch.
  ///
  /// In en, this message translates to:
  /// **'Dutch'**
  String get languageDutch;

  /// No description provided for @languagePolish.
  ///
  /// In en, this message translates to:
  /// **'Polish'**
  String get languagePolish;

  /// No description provided for @languageUkrainian.
  ///
  /// In en, this message translates to:
  /// **'Ukrainian'**
  String get languageUkrainian;

  /// No description provided for @targetAuto.
  ///
  /// In en, this message translates to:
  /// **'Target · Vietnamese / English'**
  String get targetAuto;

  /// No description provided for @targetPrefix.
  ///
  /// In en, this message translates to:
  /// **'Target · '**
  String get targetPrefix;

  /// No description provided for @sourceText.
  ///
  /// In en, this message translates to:
  /// **'Original text'**
  String get sourceText;

  /// No description provided for @editableSource.
  ///
  /// In en, this message translates to:
  /// **'Editable original text'**
  String get editableSource;

  /// No description provided for @languagesUnavailable.
  ///
  /// In en, this message translates to:
  /// **'Cannot load languages. Using the fallback list.'**
  String get languagesUnavailable;

  /// No description provided for @openingImage.
  ///
  /// In en, this message translates to:
  /// **'Opening image…'**
  String get openingImage;

  /// No description provided for @sharedImageError.
  ///
  /// In en, this message translates to:
  /// **'Cannot open the shared image.'**
  String get sharedImageError;

  /// No description provided for @shareHint.
  ///
  /// In en, this message translates to:
  /// **'Share some text or an image.'**
  String get shareHint;

  /// No description provided for @recognizing.
  ///
  /// In en, this message translates to:
  /// **'Recognizing text…'**
  String get recognizing;

  /// No description provided for @noTextInImage.
  ///
  /// In en, this message translates to:
  /// **'No text recognized. You can enter the text manually.'**
  String get noTextInImage;

  /// No description provided for @serverNotConfigured.
  ///
  /// In en, this message translates to:
  /// **'This build has no server configuration.'**
  String get serverNotConfigured;

  /// No description provided for @extensionNeedsNetwork.
  ///
  /// In en, this message translates to:
  /// **'Cannot connect. This extension requires a network connection; open Swipelate to use a downloaded English–Vietnamese offline pack.'**
  String get extensionNeedsNetwork;

  /// No description provided for @serviceRetry.
  ///
  /// In en, this message translates to:
  /// **'The service is temporarily unavailable. Try again.'**
  String get serviceRetry;

  /// No description provided for @connectionRetry.
  ///
  /// In en, this message translates to:
  /// **'Cannot connect. Try again.'**
  String get connectionRetry;

  /// No description provided for @googleResult.
  ///
  /// In en, this message translates to:
  /// **'Translation · Google'**
  String get googleResult;

  /// No description provided for @photoPermission.
  ///
  /// In en, this message translates to:
  /// **'Choose an image to recognize and translate text.'**
  String get photoPermission;

  /// No description provided for @cameraPermission.
  ///
  /// In en, this message translates to:
  /// **'Take a photo to recognize and translate text.'**
  String get cameraPermission;

  /// No description provided for @vocabTitle.
  ///
  /// In en, this message translates to:
  /// **'Vocabulary'**
  String get vocabTitle;

  /// No description provided for @vocabSave.
  ///
  /// In en, this message translates to:
  /// **'Save to vocabulary'**
  String get vocabSave;

  /// No description provided for @vocabUnsave.
  ///
  /// In en, this message translates to:
  /// **'Remove card'**
  String get vocabUnsave;

  /// No description provided for @vocabFull.
  ///
  /// In en, this message translates to:
  /// **'Your deck has reached the 5,000-card limit.'**
  String get vocabFull;

  /// No description provided for @vocabLocalError.
  ///
  /// In en, this message translates to:
  /// **'Could not read or save the local deck.'**
  String get vocabLocalError;

  /// No description provided for @vocabSignIn.
  ///
  /// In en, this message translates to:
  /// **'Sign in on the Polish tab to sync.'**
  String get vocabSignIn;

  /// No description provided for @vocabDifferentAccount.
  ///
  /// In en, this message translates to:
  /// **'This deck is linked to another Swipelate account.'**
  String get vocabDifferentAccount;

  /// No description provided for @vocabSyncMore.
  ///
  /// In en, this message translates to:
  /// **'Sync progress was saved. Sync again to get the remaining cards.'**
  String get vocabSyncMore;

  /// No description provided for @vocabSyncError.
  ///
  /// In en, this message translates to:
  /// **'Could not sync the deck. Your local cards are still available.'**
  String get vocabSyncError;

  /// No description provided for @vocabSelectText.
  ///
  /// In en, this message translates to:
  /// **'Select a word or short passage on the page first.'**
  String get vocabSelectText;

  /// No description provided for @vocabReaderButton.
  ///
  /// In en, this message translates to:
  /// **'Translate and save selected text'**
  String get vocabReaderButton;

  /// No description provided for @vocabClose.
  ///
  /// In en, this message translates to:
  /// **'Close'**
  String get vocabClose;

  /// No description provided for @vocabRemoved.
  ///
  /// In en, this message translates to:
  /// **'Card removed'**
  String get vocabRemoved;

  /// No description provided for @vocabUndo.
  ///
  /// In en, this message translates to:
  /// **'Undo'**
  String get vocabUndo;

  /// No description provided for @vocabStudy.
  ///
  /// In en, this message translates to:
  /// **'Review'**
  String get vocabStudy;

  /// No description provided for @vocabQuiz.
  ///
  /// In en, this message translates to:
  /// **'Quiz'**
  String get vocabQuiz;

  /// No description provided for @vocabQuizMinimum.
  ///
  /// In en, this message translates to:
  /// **'Add at least four distinct answers to start a quiz.'**
  String get vocabQuizMinimum;

  /// No description provided for @vocabReverse.
  ///
  /// In en, this message translates to:
  /// **'Reverse front and back'**
  String get vocabReverse;

  /// No description provided for @vocabSyncing.
  ///
  /// In en, this message translates to:
  /// **'Syncing your deck…'**
  String get vocabSyncing;

  /// No description provided for @vocabLocalOnly.
  ///
  /// In en, this message translates to:
  /// **'This deck is stored on this device. Choose Sync to share it with your Swipelate account.'**
  String get vocabLocalOnly;

  /// No description provided for @vocabSyncNow.
  ///
  /// In en, this message translates to:
  /// **'Sync'**
  String get vocabSyncNow;

  /// No description provided for @vocabStopSync.
  ///
  /// In en, this message translates to:
  /// **'Turn off sync'**
  String get vocabStopSync;

  /// No description provided for @vocabSearch.
  ///
  /// In en, this message translates to:
  /// **'Search cards'**
  String get vocabSearch;

  /// No description provided for @vocabEmpty.
  ///
  /// In en, this message translates to:
  /// **'Save a translation to create your first card.'**
  String get vocabEmpty;

  /// No description provided for @vocabNoMatch.
  ///
  /// In en, this message translates to:
  /// **'No matching cards.'**
  String get vocabNoMatch;

  /// No description provided for @vocabAgain.
  ///
  /// In en, this message translates to:
  /// **'Again'**
  String get vocabAgain;

  /// No description provided for @vocabHard.
  ///
  /// In en, this message translates to:
  /// **'Hard'**
  String get vocabHard;

  /// No description provided for @vocabGood.
  ///
  /// In en, this message translates to:
  /// **'Good'**
  String get vocabGood;

  /// No description provided for @vocabEasy.
  ///
  /// In en, this message translates to:
  /// **'Easy'**
  String get vocabEasy;

  /// No description provided for @vocabFinished.
  ///
  /// In en, this message translates to:
  /// **'Session complete'**
  String get vocabFinished;

  /// No description provided for @vocabShowFront.
  ///
  /// In en, this message translates to:
  /// **'Tap to show front'**
  String get vocabShowFront;

  /// No description provided for @vocabReveal.
  ///
  /// In en, this message translates to:
  /// **'Tap to reveal answer'**
  String get vocabReveal;

  /// No description provided for @vocabOneMinute.
  ///
  /// In en, this message translates to:
  /// **'1 minute'**
  String get vocabOneMinute;

  /// No description provided for @vocabCorrect.
  ///
  /// In en, this message translates to:
  /// **'Correct'**
  String get vocabCorrect;

  /// No description provided for @vocabNext.
  ///
  /// In en, this message translates to:
  /// **'Next'**
  String get vocabNext;

  /// No description provided for @vocabDueCount.
  ///
  /// In en, this message translates to:
  /// **'{count} due'**
  String vocabDueCount(int count);

  /// No description provided for @vocabNewCount.
  ///
  /// In en, this message translates to:
  /// **'{count} new'**
  String vocabNewCount(int count);

  /// No description provided for @vocabTotal.
  ///
  /// In en, this message translates to:
  /// **'{count} cards'**
  String vocabTotal(int count);

  /// No description provided for @vocabStreak.
  ///
  /// In en, this message translates to:
  /// **'{count}-day streak'**
  String vocabStreak(int count);

  /// No description provided for @vocabSynced.
  ///
  /// In en, this message translates to:
  /// **'Synced on {date}'**
  String vocabSynced(String date);

  /// No description provided for @vocabScore.
  ///
  /// In en, this message translates to:
  /// **'{score}/{total} correct'**
  String vocabScore(int score, int total);

  /// No description provided for @vocabReviewed.
  ///
  /// In en, this message translates to:
  /// **'Reviewed {count} cards'**
  String vocabReviewed(int count);

  /// No description provided for @vocabProgress.
  ///
  /// In en, this message translates to:
  /// **'{current}/{total}'**
  String vocabProgress(int current, int total);

  /// No description provided for @vocabNextDays.
  ///
  /// In en, this message translates to:
  /// **'{days} days'**
  String vocabNextDays(num days);

  /// No description provided for @vocabAnswer.
  ///
  /// In en, this message translates to:
  /// **'Correct answer: {answer}'**
  String vocabAnswer(String answer);

  /// No description provided for @accountTargetChoose.
  ///
  /// In en, this message translates to:
  /// **'Select a target language in Translate before saving.'**
  String get accountTargetChoose;

  /// No description provided for @accountTargetEmpty.
  ///
  /// In en, this message translates to:
  /// **'The account has no saved target language supported on this device.'**
  String get accountTargetEmpty;

  /// No description provided for @accountTargetSaved.
  ///
  /// In en, this message translates to:
  /// **'Target language saved to your account.'**
  String get accountTargetSaved;

  /// No description provided for @accountTargetApplied.
  ///
  /// In en, this message translates to:
  /// **'Account target language applied.'**
  String get accountTargetApplied;

  /// No description provided for @accountTargetUpload.
  ///
  /// In en, this message translates to:
  /// **'Save target language'**
  String get accountTargetUpload;

  /// No description provided for @accountTargetDownload.
  ///
  /// In en, this message translates to:
  /// **'Apply language from account'**
  String get accountTargetDownload;
}

class _AppLocalizationsDelegate
    extends LocalizationsDelegate<AppLocalizations> {
  const _AppLocalizationsDelegate();

  @override
  Future<AppLocalizations> load(Locale locale) {
    return SynchronousFuture<AppLocalizations>(lookupAppLocalizations(locale));
  }

  @override
  bool isSupported(Locale locale) =>
      <String>['en', 'vi'].contains(locale.languageCode);

  @override
  bool shouldReload(_AppLocalizationsDelegate old) => false;
}

AppLocalizations lookupAppLocalizations(Locale locale) {
  // Lookup logic when only language code is specified.
  switch (locale.languageCode) {
    case 'en':
      return AppLocalizationsEn();
    case 'vi':
      return AppLocalizationsVi();
  }

  throw FlutterError(
    'AppLocalizations.delegate failed to load unsupported locale "$locale". This is likely '
    'an issue with the localizations generation tool. Please file an issue '
    'on GitHub with a reproducible sample app and the gen-l10n configuration '
    'that was used.',
  );
}
