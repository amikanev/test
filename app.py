from flask import Flask, render_template, jsonify, request, Response, stream_with_context
from flask_cors import CORS
from dotenv import load_dotenv
from pyVim.connect import SmartConnect
from pyVmomi import vim
import json
import time
import os
import queue
import threading
from datetime import datetime
from pathlib import Path

load_dotenv()

app = Flask(__name__)
CORS(app)

CONFIGS_DIR = Path('./configs')
CONFIGS_DIR.mkdir(exist_ok=True)

# Глобальная очередь для событий
event_queue = queue.Queue()
active_clients = []

# vSphere соединение
connection = None

vms_array = []

STATIC_VERSION = int(datetime.now().timestamp())


@app.context_processor
def utility_processor():
    """Добавляем версию статики в шаблоны"""
    return dict(static_version=STATIC_VERSION)

def get_vsphere_connection():
    global connection
    if not connection:
        connection = SmartConnect(
            host=os.getenv("VSPHERE_HOST", "vmw-vcsa01.mont.vsphere"),
            user=os.getenv("VSPHERE_USERNAME"),
            pwd=os.getenv("VSPHERE_PASSWORD"),
            disableSslCertValidation=True
        )
    return connection

def get_all_vms():
    conn = get_vsphere_connection()
    content = conn.RetrieveContent()
    container = content.viewManager.CreateContainerView(content.rootFolder, [vim.VirtualMachine], True)
    global vms_array
    vms_array = container.view

def get_vm_by_name(name):
    for virtual_machine in vms_array:
        if name == virtual_machine.config.name:
            return virtual_machine
    return None

def create_subfolder(parent, new_folder_name):
    for folder in parent.childEntity:
        if new_folder_name == folder.name:
            return folder
    return parent.CreateFolder(new_folder_name)

def get_all_networks():
    conn = get_vsphere_connection()
    content = conn.RetrieveContent()
    network_container = content.viewManager.CreateContainerView(
        content.rootFolder, [vim.Network], True
    )
    return network_container

def get_network_by_name(name, network_container):
    for network in network_container.view:
        if name in network.name:
            return network
    return None

def send_event(event_type, data):
    """Отправка события всем подключенным клиентам"""
    event = {
        "type": event_type,
        "data": data,
        "timestamp": datetime.now().isoformat()
    }
    event_queue.put(event)

@app.route('/api/created-vms', methods=['POST'])
def get_created_vms():
    try:
        data = request.json
        tasks = data.get('tasks', [])
        
        created_vms = []
        
        for task in tasks:
            source_vm_name = task.get('source_vm_name')
            target_name_base = task.get('target_vm_name', '')
            count = task.get('count', 1)
            start_index = task.get('start_index', 1)
            folder_name = task.get('new_folder', '')
            
            for i in range(count):
                vm_number = start_index + i
                final_vm_number = ""
                if vm_number < 10:
                    final_vm_number = f"0{vm_number}"
                else:
                    final_vm_number = vm_number
                
                if target_name_base:
                    vm_name = f"{target_name_base}-{final_vm_number}"
                else:
                    vm_name = f"{source_vm_name}-{final_vm_number}"
                
                vm = get_vm_by_name(vm_name)
                if vm:
                    power_state = str(vm.runtime.powerState)
                    created_vms.append({
                        'name': vm_name,
                        'source': source_vm_name,
                        'folder': f"{folder_name}-{vm_number}" if folder_name else '',
                        'power_state': power_state,
                        'power_state_display': '🟢 Включена' if power_state == 'poweredOn' else '🔴 Выключена',
                        'index': vm_number
                    })
                    print(created_vms)
        return jsonify({'vms': created_vms})
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/vm/power', methods=['POST'])
def power_created_vm():
    """Управление питанием созданной ВМ"""
    try:
        data = request.json
        vm_name = data.get('vm_name')
        action = data.get('action')
        
        if not vm_name or not action:
            return jsonify({'error': 'Нет названия ВМ или действия по питанию'}), 400
        
        vm = get_vm_by_name(vm_name)
        if not vm:
            return jsonify({'error': f'VM {vm_name} not found'}), 404
        
        current_state = vm.runtime.powerState
        
        def run_power_action():
            try:
                send_event('power_action', {
                    'vm_name': vm_name,
                    'action': action,
                    'status': 'started',
                    'message': f"Starting {action} operation for {vm_name}"
                })
                
                task = None
                
                if action == 'start':
                    if current_state == vim.VirtualMachinePowerState.poweredOn:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'skipped',
                            'message': f"ВМ {vm_name} уже включена"
                        })
                        return
                    task = vm.PowerOn()
                    
                elif action == 'stop':
                    if current_state == vim.VirtualMachinePowerState.poweredOff:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'skipped',
                            'message': f"ВМ {vm_name} уже выключена"
                        })
                        return
                    task = vm.PowerOff()
                    
                elif action == 'restart':
                    if current_state == vim.VirtualMachinePowerState.poweredOff:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'skipped',
                            'message': f"Невозможно перезапустить {vm_name} - ВМ выключена"
                        })
                        return
                    task = vm.Reset()
                    
                elif action == 'shutdown':
                    if current_state == vim.VirtualMachinePowerState.poweredOff:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'skipped',
                            'message': f"ВМ {vm_name} уже выключена"
                        })
                        return
                    task = vm.ShutdownGuest()
                
                if task:
                    while task.info.state not in [vim.TaskInfo.State.success, vim.TaskInfo.State.error]:
                        time.sleep(1)
                    
                    if task.info.state == vim.TaskInfo.State.success:
                        new_state = vm.runtime.powerState
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'completed',
                            'new_state': str(new_state),
                            'message': f"Удачно {action} {vm_name}"
                        })
                    else:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'failed',
                            'message': f"Ошибка {action} {vm_name}: {task.info.error}"
                        })
                        
            except Exception as e:
                send_event('power_action', {
                    'vm_name': vm_name,
                    'action': action,
                    'status': 'error',
                    'message': f"Error: {str(e)}"
                })
        
        # Запускаем в отдельном потоке
        thread = threading.Thread(target=run_power_action)
        thread.daemon = True
        thread.start()
        
        return jsonify({'status': 'started', 'message': f'Power {action} operation started for {vm_name}'})
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/vms/power/batch', methods=['POST'])
def power_vms_batch():
    try:
        data = request.json
        vm_names = data.get('vm_names', [])
        print(vm_names)
        action = data.get('action')
        
        if not vm_names or not action:
            return jsonify({'error': 'Нужно название ВМ и действия питания'}), 400
        
        send_event('batch_power_action', {
            'action': action,
            'total': len(vm_names),
            'status': 'started',
            'message': f"Starting {action} operation for {len(vm_names)} VMs"
        })
        
        def run_batch_power():
            success_count = 0
            failed_count = 0
            skipped_count = 0
            
            for vm_name in vm_names:
                try:
                    vm = get_vm_by_name(vm_name)
                    if not vm:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'error',
                            'message': f"ВМ {vm_name} не найдена"
                        })
                        failed_count += 1
                        continue
                    
                    current_state = vm.runtime.powerState
                    task = None
                    
                    if action == 'start':
                        if current_state == vim.VirtualMachinePowerState.poweredOn:
                            send_event('power_action', {
                                'vm_name': vm_name,
                                'action': action,
                                'status': 'skipped',
                                'message': f"ВМ {vm_name} уже включена"
                            })
                            skipped_count += 1
                            continue
                        task = vm.PowerOn()
                        
                    elif action == 'stop':
                        if current_state == vim.VirtualMachinePowerState.poweredOff:
                            send_event('power_action', {
                                'vm_name': vm_name,
                                'action': action,
                                'status': 'skipped',
                                'message': f"ВМ {vm_name} уже выключена"
                            })
                            skipped_count += 1
                            continue
                        task = vm.PowerOff()
                        
                    elif action == 'restart':
                        if current_state == vim.VirtualMachinePowerState.poweredOff:
                            send_event('power_action', {
                                'vm_name': vm_name,
                                'action': action,
                                'status': 'skipped',
                                'message': f"Невозможно перезапустить {vm_name} - ВМ выключена"
                            })
                            skipped_count += 1
                            continue
                        task = vm.Reset()
                        
                    elif action == 'shutdown':
                        if current_state == vim.VirtualMachinePowerState.poweredOff:
                            send_event('power_action', {
                                'vm_name': vm_name,
                                'action': action,
                                'status': 'skipped',
                                'message': f"ВМ {vm_name} уже выключена"
                            })
                            skipped_count += 1
                            continue
                        task = vm.ShutdownGuest()
                    
                    if task:
                        send_event('power_action', {
                            'vm_name': vm_name,
                            'action': action,
                            'status': 'started',
                            'message': f"{action} {vm_name}..."
                        })
                        
                        while task.info.state not in [vim.TaskInfo.State.success, vim.TaskInfo.State.error]:
                            time.sleep(0.5)
                        
                        if task.info.state == vim.TaskInfo.State.success:
                            send_event('power_action', {
                                'vm_name': vm_name,
                                'action': action,
                                'status': 'completed',
                                'message': f"Действие {action} успешно выполнено на {vm_name}"
                            })
                            success_count += 1
                        else:
                            send_event('power_action', {
                                'vm_name': vm_name,
                                'action': action,
                                'status': 'failed',
                                'message': f"Ошибка {action} {vm_name}"
                            })
                            failed_count += 1
                            
                except Exception as e:
                    send_event('power_action', {
                        'vm_name': vm_name,
                        'action': action,
                        'status': 'error',
                        'message': f"Ошибка {action} {vm_name}: {str(e)}"
                    })
                    failed_count += 1
                
                time.sleep(0.5)
            
            send_event('batch_power_action', {
                'action': action,
                'total': len(vm_names),
                'success': success_count,
                'failed': failed_count,
                'skipped': skipped_count,
                'status': 'completed',
                'message': f"Выполнение {action} закончено: {success_count} успешно, {failed_count} неуспешно, {skipped_count} пропущено"
            })
        
        thread = threading.Thread(target=run_batch_power)
        thread.daemon = True
        thread.start()
        
        return jsonify({'status': 'started', 'message': f'Выполнение {action} запущено для {len(vm_names)} ВМ'})
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/created-vms/refresh', methods=['POST'])
def refresh_created_vms():
    try:
        data = request.json
        tasks = data.get('tasks', [])
        
        updated_vms = []
        
        for task in tasks:
            source_vm_name = task.get('source_vm_name')
            target_name_base = task.get('target_vm_name', '')
            count = task.get('count', 1)
            start_index = task.get('start_index', 1)
            folder_name = task.get('new_folder', '')
            
            for i in range(count):
                vm_number = start_index + i
                final_vm_number = ""
                if vm_number < 10:
                    final_vm_number = f"0{vm_number}"
                else:
                    final_vm_number = vm_number
                
                if target_name_base:
                    vm_name = f"{target_name_base}-{final_vm_number}"
                else:
                    vm_name = f"{source_vm_name}-{final_vm_number}"
                
                vm = get_vm_by_name(vm_name)
                if vm:
                    power_state = str(vm.runtime.powerState)
                    updated_vms.append({
                        'name': vm_name,
                        'power_state': power_state,
                        'power_state_display': '🟢 Включена' if power_state == 'poweredOn' else '🔴 Выключена'
                    })
        
        return jsonify({'vms': updated_vms})
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/configs', methods=['GET'])
def get_configs():
    try:
        configs = []
        for file_path in CONFIGS_DIR.glob('*.json'):
            with open(file_path, 'r', encoding='utf-8') as f:
                config_data = json.load(f)
                configs.append({
                    'name': file_path.stem,
                    'filename': file_path.name,
                    'template_name': config_data.get('template_name', file_path.stem),
                    'modified': datetime.fromtimestamp(file_path.stat().st_mtime).isoformat(),
                    'clone_tasks_count': len(config_data.get('clone_tasks', []))
                })
        return jsonify({'configs': sorted(configs, key=lambda x: x['modified'], reverse=True)})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/configs/<config_name>', methods=['GET'])
def get_config(config_name):
    try:
        config_path = CONFIGS_DIR / f"{config_name}.json"
        if not config_path.exists():
            return jsonify({'error': 'Конфигурация не найдена'}), 404
        
        with open(config_path, 'r', encoding='utf-8') as f:
            config_data = json.load(f)
        return jsonify(config_data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/configs', methods=['POST'])
def save_config():
    try:
        data = request.json
        config_name = data.get('name')
        template_name = data.get('template_name')
        clone_tasks = data.get('clone_tasks', [])
        
        if not config_name:
            return jsonify({'error': 'Необходимо название конфига'}), 400
        
        if not clone_tasks:
            return jsonify({'error': 'Нет задач для клонирования'}), 400
        
        safe_name = "".join(c for c in config_name if c.isalnum() or c in ('-', '_', ' ')).strip()
        if not safe_name:
            safe_name = f"config_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
        
        config_data = {
            'template_name': template_name or config_name,
            'clone_tasks': clone_tasks,
            'created_at': datetime.now().isoformat(),
            'version': '1.0'
        }
        
        config_path = CONFIGS_DIR / f"{safe_name}.json"
        with open(config_path, 'w', encoding='utf-8') as f:
            json.dump(config_data, f, indent=2, ensure_ascii=False)
        
        return jsonify({
            'status': 'success',
            'message': f'Конфиг сохранён как {safe_name}',
            'config_name': safe_name
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/configs/<config_name>', methods=['PUT'])
def update_config(config_name):
    try:
        data = request.json
        config_path = CONFIGS_DIR / f"{config_name}.json"
        
        if not config_path.exists():
            return jsonify({'error': 'Config not found'}), 404
        
        with open(config_path, 'r', encoding='utf-8') as f:
            config_data = json.load(f)
        
        # Обновляем данные
        config_data['template_name'] = data.get('template_name', config_data.get('template_name'))
        config_data['clone_tasks'] = data.get('clone_tasks', config_data.get('clone_tasks'))
        config_data['updated_at'] = datetime.now().isoformat()
        
        with open(config_path, 'w', encoding='utf-8') as f:
            json.dump(config_data, f, indent=2, ensure_ascii=False)
        
        return jsonify({'status': 'success', 'message': f'Конфиг {config_name} обновлён'})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/configs/<config_name>', methods=['DELETE'])
def delete_config(config_name):
    try:
        config_path = CONFIGS_DIR / f"{config_name}.json"
        if not config_path.exists():
            return jsonify({'error': 'Config not found'}), 404
        
        config_path.unlink()
        return jsonify({'status': 'success', 'message': f'Конфиг {config_name} удалён'})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

def clone_vm_task(config):
    try:
        source_vm_name = config.get('source_vm_name')
        target_name_base = config.get('target_vm_name', '')
        count = config.get('count', 1)
        start_index = config.get('start_index', 1) 
        power_on = config.get('power_on', False)
        folder_name = config.get('new_folder', '')
        networks_config = config.get('network', [])
        
        send_event('info', f"Начало клонирования {source_vm_name} (начальный индекс - {start_index})")
        
        source_vm = get_vm_by_name(source_vm_name)
        if not source_vm:
            send_event('error', f"Исходная машина {source_vm_name} не найдена")
            return
        
        ethernet_devices = []
        for device in source_vm.config.hardware.device:
            if isinstance(device, vim.vm.device.VirtualVmxnet3) or isinstance(device, vim.vm.device.VirtualE1000e) or isinstance(device, vim.vm.device.VirtualE1000):
                ethernet_devices.append(device)
        
        networks = get_all_networks()
        
        for i in range(count):
            vm_number = start_index + i
            final_vm_number = ""
            if vm_number < 10:
                final_vm_number = f"0{vm_number}"
            else:
                final_vm_number = vm_number

            if target_name_base:
                target_name = f"{target_name_base}-{final_vm_number}"
            else:
                target_name = f"{source_vm_name}-{final_vm_number}"
            
            if get_vm_by_name(target_name):
                send_event('skip', {
                    'vm_name': target_name,
                    'message': f"⚠️ ВМ {target_name} уже существует"
                })
                continue
            
            send_event('start_clone', {
                'vm_name': target_name,
                'progress': f"{vm_number}/{start_index + count - 1}"
            })
            
            if folder_name:
                final_folder_name = f"{folder_name}-{final_vm_number}"
                parent_folder = create_subfolder(source_vm.parent.parent, f"Container {folder_name}")
                clone_folder = create_subfolder(parent_folder, final_folder_name)
            else:
                clone_folder = source_vm.parent
            
            clone_spec = vim.vm.CloneSpec()
            clone_spec.location = vim.vm.RelocateSpec()
            clone_spec.powerOn = power_on
            
            if networks_config:
                config_spec = vim.vm.ConfigSpec()
                for net_idx, network_cfg in enumerate(networks_config):
                    final_network_index = int(network_cfg.get('start', 0)) + int(network_cfg.get('step', 0)) * i
                    network_obj = get_network_by_name(str(final_network_index), networks)
                    
                    if network_obj and net_idx < len(ethernet_devices):
                        nic = ethernet_devices[net_idx]
                        
                        # Сохраняем оригинальный MAC если нужно
                        keep_original_mac = network_cfg.get('keep_original_mac', False)
                        original_mac = None
                        
                        if keep_original_mac and hasattr(nic, 'macAddress') and nic.macAddress:
                            original_mac = nic.macAddress
                            send_event('info', {
                                'vm_name': target_name,
                                'message': f"Сохранение оригинального MAC-адреса для интерфейса {net_idx+1}: {original_mac}"
                            })
                        
                        if "DistributedVirtualPortgroup" in str(type(network_obj)):
                            dvpg_view = network_obj
                            vds_view = network_obj.config.distributedVirtualSwitch
                            
                            port_connection = vim.dvs.PortConnection()
                            port_connection.switchUuid = vds_view.uuid
                            port_connection.portgroupKey = dvpg_view.key
                            
                            backing = vim.vm.device.VirtualEthernetCard.DistributedVirtualPortBackingInfo()
                            backing.port = port_connection
                            nic.backing = backing
                            
                            device_spec = vim.vm.device.VirtualDeviceSpec()
                            device_spec.operation = vim.vm.device.VirtualDeviceSpec.Operation.edit
                            device_spec.device = nic
                            
                            # Устанавливаем MAC-адрес если нужно сохранить оригинальный
                            if keep_original_mac and original_mac:
                                device_spec.device.addressType = 'manual'
                                device_spec.device.macAddress = original_mac
                            
                            config_spec.deviceChange.append(device_spec)
                        else:
                            # Для стандартных портгрупп
                            nic.backing = vim.vm.device.VirtualEthernetCard.NetworkBackingInfo()
                            nic.backing.deviceName = network_obj.name
                            nic.backing.network = network_obj
                            
                            device_spec = vim.vm.device.VirtualDeviceSpec()
                            device_spec.operation = vim.vm.device.VirtualDeviceSpec.Operation.edit
                            device_spec.device = nic
                            
                            # Устанавливаем MAC-адрес если нужно сохранить оригинальный
                            if keep_original_mac and original_mac:
                                device_spec.device.addressType = 'manual'
                                device_spec.device.macAddress = original_mac
                            
                            config_spec.deviceChange.append(device_spec)
                
                clone_spec.config = config_spec

            try:
                send_event('progress', {
                    'vm_name': target_name,
                    'percent': 0,
                    'message': f"Клонирование {target_name}"
                })
                
                task = source_vm.Clone(folder=clone_folder, name=target_name, spec=clone_spec)
                
                last_progress = -1
                while task.info.state not in [vim.TaskInfo.State.success, vim.TaskInfo.State.error]:
                    if task.info.progress and task.info.progress != last_progress:
                        last_progress = task.info.progress
                        send_event('progress', {
                            'vm_name': target_name,
                            'percent': task.info.progress,
                            'message': f"Клонирование {target_name} "
                        })
                    time.sleep(1)
                
                if task.info.state == vim.TaskInfo.State.success:
                    send_event('progress', {
                        'vm_name': target_name,
                        'percent': 100,
                        'message': f"Реконфигурация {target_name}"
                    })
                    time.sleep(0.5)
                    
                    send_event('complete', {
                        'vm_name': target_name,
                        'message': f"✅ Успешно склонирована {target_name}"
                    })
                else:
                    send_event('error', {
                        'vm_name': target_name,
                        'message': f"❌ Ошибка при клонировании {target_name}: {task.info.error}"
                    })
                    
            except Exception as e:
                send_event('error', {
                    'vm_name': target_name,
                    'message': f"❌ Ошибка при клонировании {target_name}: {str(e)}"
                })
        
        send_event('info', f"Все клоны {source_vm_name} созданы. (от {start_index} до {start_index + count - 1})")
        
    except Exception as e:
        send_event('error', f"Ошибка задачи: {str(e)}")

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/api/vms')
def get_vms():
    try:
        vms = []
        for vm in vms_array:
            vms.append({
                'name': vm.config.name,
                'power_state': str(vm.runtime.powerState),
                'cpu': vm.config.hardware.numCPU,
                'memory': vm.config.hardware.memoryMB
            })
        return jsonify({'vms': vms})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/networks')
def get_networks_info():
    try:
        networks = []
        network_container = get_all_networks()
        for network in network_container.view:
            networks.append({
                'name': network.name,
                'type': str(type(network).__name__)
            })
        return jsonify({'networks': networks})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/clone', methods=['POST'])
def start_clone():
    data = request.json
    task_config = data.get('config')
    
    if not task_config:
        return jsonify({'error': 'No configuration provided'}), 400
    
    thread = threading.Thread(target=clone_vm_task, args=(task_config,))
    thread.daemon = True
    thread.start()
    
    return jsonify({'status': 'started'})
def run_batch():
    tasks_data = batch_tasks 
    
    send_event('start', f"Starting batch clone of {len(tasks_data)} tasks")
    
    total_vms = sum(task.get('count', 1) for task in tasks_data)
    send_event('total', {'total': total_vms})
    
    completed_vms = 0
    
    for task in tasks_data:
        clone_vm_task(task)
        completed_vms += task.get('count', 1)
        send_event('batch_progress', {
            'completed': completed_vms,
            'total': total_vms,
            'percent': (completed_vms / total_vms) * 100
        })
    
    send_event('progress', {
        'percent': 100,
        'message': "Все клоны созданы"
    })
    
    send_event('complete', "✅ Все операции завершены")
    
    time.sleep(1)
    send_event('reset', {'reset': True})

batch_tasks = []

@app.route('/api/clone/batch', methods=['POST'])
def start_batch_clone():
    global batch_tasks
    batch_tasks = request.json.get('tasks', [])
    
    if not batch_tasks:
        return jsonify({'error': 'No tasks provided'}), 400
    
    def run():
        send_event('start', f"Starting batch clone of {len(batch_tasks)} tasks")
        
        total_vms = sum(task.get('count', 1) for task in batch_tasks)
        send_event('total', {'total': total_vms})
        
        completed_vms = 0
        
        for task in batch_tasks:
            clone_vm_task(task)
            completed_vms += task.get('count', 1)
            send_event('batch_progress', {
                'completed': completed_vms,
                'total': total_vms,
                'percent': (completed_vms / total_vms) * 100
            })
        
        send_event('progress', {
            'percent': 100,
            'message': "🥥 Все клоны успешно созданы "
        })
        time.sleep(1)
        
        send_event('complete', "✅ Все задачи успешно завершены")
        
        time.sleep(1)
        send_event('reset', {'reset': True})
    
    thread = threading.Thread(target=run)
    thread.daemon = True
    thread.start()
    
    return jsonify({'status': 'started', 'task_count': len(batch_tasks)})

@app.route('/api/stream')
def stream():
    def generate():
        client_id = id(threading.current_thread())
        active_clients.append(client_id)
        
        try:
            while True:
                try:
                    event = event_queue.get(timeout=30) 
                    yield f"data: {json.dumps(event)}\n\n"
                except queue.Empty:
                    yield ": heartbeat\n\n"
        except GeneratorExit:
            active_clients.remove(client_id)
    
    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
            'Connection': 'keep-alive'
        }
    )

if __name__ == '__main__':
    get_all_vms()
    app.run(debug=True, port=5000, threaded=True)