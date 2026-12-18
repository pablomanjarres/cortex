import SwiftUI
import UIKit

/// Cortex color tokens, matching `:root` (light) and `.dark` in src/index.css.
extension Color {
    static let canvas = Color(light: 0xF2F4EF, dark: 0x181C1B)
    static let surface = Color(light: 0xFCFDF9, dark: 0x232A27)
    static let ink = Color(light: 0x26332D, dark: 0xEDF1EC)
    static let inkMuted = Color(light: 0x55645B, dark: 0xB6C2BB)
    static let line = Color(light: 0xD4DDD4, dark: 0x3D4943)
    static let action = Color(light: 0x246B5B, dark: 0x85C7B4)
    static let onAction = Color(light: 0xFFFFFF, dark: 0x142A23)
    static let danger = Color(light: 0xB4423F, dark: 0xED9690)

    private init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}
