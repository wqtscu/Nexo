import AppKit
import SwiftUI

// SwiftUI menu actions run while AppKit is ending menu tracking. Present on
// the next main-loop turn and retain the panel through its completion callback.
@MainActor final class NativeFilePicker:ObservableObject {
    private var panel:NSOpenPanel?

    func choose(configure:(NSOpenPanel)->Void,onSelection:@escaping ([URL])->Void){
        guard panel==nil else{return}
        let picker=NSOpenPanel()
        configure(picker)
        panel=picker
        DispatchQueue.main.async{[weak self] in
            guard let self,self.panel===picker else{return}
            let finish:(NSApplication.ModalResponse)->Void = {[weak self] response in
                guard let self,self.panel===picker else{return}
                let urls=response == .OK ? picker.urls:[]
                self.panel=nil
                if response == .OK{onSelection(urls)}
            }
            var host=NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first{$0.isVisible && $0 !== picker}
            while let sheet=host?.attachedSheet,sheet !== picker{host=sheet}
            if let host,host !== picker {picker.beginSheetModal(for:host,completionHandler:finish)}
            else {picker.begin(completionHandler:finish)}
        }
    }

    func cancel(){
        guard let picker=panel else{return}
        panel=nil
        if let host=picker.sheetParent{host.endSheet(picker,returnCode:.cancel)}
        else if picker.isVisible{picker.cancel(nil)}
    }
}
