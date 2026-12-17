import UIKit
import Capacitor
import AVFAudio
import AVFoundation

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var mediaPermissionsRequested = false

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Sesión de audio: el móvil hace de micrófono en streaming, así que
        // el modo que espera WebRTC es playAndRecord + voiceChat. Con el
        // modo "audio" en segundo plano declarado en el Info.plist, el
        // micrófono sigue vivo aunque el usuario bloquee la pantalla.
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .defaultToSpeaker])
        try? session.setActive(true)
        return true
    }

    // Pide cámara y micrófono cuando la app ya está en primer plano. Hacerlo
    // en didFinishLaunching hacía que iOS ignorara el diálogo del micrófono:
    // la app aún no estaba activa y el permiso se quedaba sin conceder, por
    // eso los videos se guardaban sin sonido.
    private func requestMediaPermissionsIfNeeded() {
        guard !mediaPermissionsRequested else { return }
        mediaPermissionsRequested = true
        // Pequeña espera: el primer diálogo no debe competir con la escena.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            self?.requestMediaPermissions()
        }
    }

    private func requestMediaPermissions() {
        let askMicrophone = {
            DispatchQueue.main.async {
                if #available(iOS 17.0, *) {
                    if AVAudioApplication.shared.recordPermission == .undetermined {
                        AVAudioApplication.requestRecordPermission { _ in }
                    }
                } else {
                    let audioSession = AVAudioSession.sharedInstance()
                    if audioSession.recordPermission == .undetermined {
                        audioSession.requestRecordPermission { _ in }
                    }
                }
            }
        }

        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
            // Encadenado: el diálogo del micrófono va después del de la cámara
            // para que iOS no descarte el segundo por estar el primero abierto.
            AVCaptureDevice.requestAccess(for: .video) { _ in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
                    askMicrophone()
                }
            }
        } else {
            askMicrophone()
        }
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
        requestMediaPermissionsIfNeeded()
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
